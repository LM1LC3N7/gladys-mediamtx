// -----------------------------------------------------------------------------
// MediamtxApp: the integration. One MediaMTX server, read only (GET requests
// of its Control API), nothing of its configuration is ever changed.
//
//   reads    every `poll_interval` s (30 by default), measured from the start
//            of the previous read: the list of the paths. Never sooner: not on
//            a reconnection to Gladys, not on a restart (the time of the last
//            read is in /data), not on the Discovery, not on the test button
//            within the interval.
//   settings of ONE path, only when it has no video and nobody knows whether
//            it is on demand (they may hold the password of a camera); an
//            option turns it off. Not known: never said "cut".
//   events   `stream_offline` after two reads in a row without video,
//            `stream_online` when it comes back. A failed read tells nothing
//            about the cameras: it fires no event and forgets none. An event
//            counts as sent only once Gladys accepted it; until then it is
//            tried again at each read. What was told is kept in /data.
//   refusal  a refused user name or password is not sent again until the user
//            saves the configuration or presses "Test the connection".
//
// Two clocks: `mono` (monotonic) decides every delay and rate; `now` (wall)
// only dates what /data keeps across restarts.
// -----------------------------------------------------------------------------

import { createLogger } from '@gladysassistant/integration-sdk';
import { Budget } from './budget.js';
import { normalizeConfig, sameAccess } from './config.js';
import {
  CLASSES,
  FEATURES,
  LIMITS,
  OFFLINE_AFTER_READS,
  PATHS,
  REASONS,
  TIMINGS,
  TRIGGERS,
  WIDGET_STREAMS,
} from './constants.js';
import {
  buildServerDevice,
  buildStreamDevice,
  createdDevices,
  serverIds,
  streamIds,
  streamNameOf,
} from './devices.js';
import { httpGet } from './http.js';
import { T } from './i18n.js';
import {
  classify,
  parseAnswer,
  parseDemand,
  parsePage,
  parsePath,
  parseVersion,
  rate,
  settingsRoute,
  validName,
} from './mediamtx.js';
import {
  addressMarks,
  credentialsMarks,
  emptyMemory,
  fileStore,
  newSalt,
  normalizeMemory,
  serializeMemory,
} from './store.js';
import { streamsWidget } from './widget.js';

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));
const rotate = (list, by) => {
  const n = list.length > 0 ? by % list.length : 0;
  return [...list.slice(n), ...list.slice(0, n)];
};

export class MediamtxApp {
  /**
   * @param {object} options
   * @param {import('@gladysassistant/integration-sdk').GladysIntegration} options.gladys
   * @param {object} [options.logger]
   * @param {object} [options.store] /data (src/store.js)
   * @param {() => number} [options.now] wall clock (ms)
   * @param {() => number} [options.mono] monotonic clock (ms)
   * @param {{ setTimeout: Function, clearTimeout: Function }} [options.timers]
   * @param {typeof httpGet} [options.request] the HTTP transport
   */
  constructor({
    gladys,
    logger = createLogger({ name: 'mediamtx' }),
    store = fileStore(),
    now = Date.now,
    mono = () => performance.now(),
    timers = globalThis,
    request = httpGet,
  }) {
    this.gladys = gladys;
    this.logger = logger;
    this.store = store;
    this.now = now;
    this.mono = mono;
    this.timers = timers;
    this.request = request;
    this.budget = new Budget({ perMinute: LIMITS.STATES_PER_MINUTE, now: mono });
    this.queue = Promise.resolve();
    this.closed = false;
    this.generation = 0;
    this.config = null;
    this.memory = emptyMemory();
    /** 'unknown' | 'loading' | 'loaded' | 'failed': /data is written only once read. */
    this.memoryState = 'unknown';
    this.memoryLoad = null;
    this.saving = false;
    this.connectSeq = 0;
    this.configFailures = 0;
    this.statusKey = null;
    this.status = null;
    this.turn = 0;
    this.resetAccess();
  }

  /** Everything known about the server, forgotten (another server or account). */
  resetAccess() {
    this.controller?.abort();
    this.controller = new AbortController();
    this.blocked = false;
    this.pausedUntilMono = 0;
    this.retryDelay = null;
    this.readPromise = null;
    this.lastReadMono = null;
    /** 'unknown' | 'ok' | 'down': the outcome of the last read. */
    this.reach = 'unknown';
    this.version = null;
    /** The last list read: { at, paths: Map, complete, skipped } */
    this.snapshot = null;
    /** path name -> class (src/constants.js), of the last read. */
    this.classes = new Map();
    /** path name -> { in, out } in kb/s, of the last read. */
    this.rates = new Map();
    /** Names of the streams with video at their last read. */
    this.wasLive = new Set();
    this.forgetSettings();
    /** path name -> reads in a row without video. */
    this.misses = new Map();
    this.discoveredKey = null;
    /** external id -> the badge last sent. */
    this.badges = new Map();
    this.widgetKey = null;
  }

  /** Which paths are on demand: asked again, when needed, at the next read. */
  forgetSettings() {
    /** name of the path settings -> on demand or not. */
    this.demand = new Map();
    /** Of them, the ones taken out of MediaMTX: asked again if they come back. */
    this.gone = new Set();
    /** name of the path settings, not understood -> when to ask again (mono). */
    this.settingsRetry = new Map();
    /** The route is refused: { status, until (mono) }. */
    this.settingsRefused = null;
  }

  // --- Small tools -------------------------------------------------------------

  enqueue(task) {
    const run = this.queue.then(task);
    this.queue = run.catch(() => {});
    return run;
  }

  /** `promise`, or a rejection after `ms` (the promise itself goes on). */
  within(promise, ms, message) {
    let handle;
    const limit = new Promise((_, reject) => {
      handle = this.timers.setTimeout(() => reject(new Error(message)), ms);
    });
    return Promise.race([promise, limit]).finally(() => this.timers.clearTimeout(handle));
  }

  stale(gen) {
    return gen !== this.generation || this.closed;
  }

  async setStatus(connected, message) {
    const key = JSON.stringify([connected, message]);
    this.status = { connected, message };
    if (key === this.statusKey) return;
    this.statusKey = key;
    await this.gladys.setConnectionStatus(connected, message).catch((err) => {
      if (this.statusKey === key) this.statusKey = null;
      this.logger.warn(`MediaMTX: status not sent to Gladys (${err?.message})`);
    });
  }

  // --- /data ----------------------------------------------------------------------

  /** Reads /data once (bounded): true when loaded. One read at a time. */
  async ensureMemory() {
    if (this.memoryState === 'loaded') return true;
    if (!this.memoryLoad) {
      this.memoryState = 'loading';
      const load = Promise.resolve()
        .then(() => this.store.load())
        .then(
          (raw) => {
            this.memory = normalizeMemory(raw, this.now());
            this.memoryState = 'loaded';
          },
          (err) => {
            this.memoryState = 'failed';
            this.logger.warn(`MediaMTX: /data not read (${err?.message ?? 'error'})`);
          },
        )
        .finally(() => {
          this.memoryLoad = null;
        });
      this.memoryLoad = load;
    }
    await this.within(this.memoryLoad, TIMINGS.dataWait, 'too slow').catch(() => {});
    return this.memoryState === 'loaded';
  }

  /** Writes /data (never over a file that was not read). Bounded, one write at a time. */
  async save() {
    if (this.memoryState !== 'loaded' || this.saving) return;
    this.saving = true;
    const write = Promise.resolve()
      .then(() => this.store.save(serializeMemory(this.memory)))
      .finally(() => {
        this.saving = false;
      });
    await this.within(write, TIMINGS.dataWait, 'too slow').catch((err) => {
      this.logger.warn(`MediaMTX: /data not written (${err?.message})`);
    });
  }

  // --- Lifecycle --------------------------------------------------------------------

  /**
   * Connected to Gladys (the first time and after every reconnection): the
   * configuration is read; when that fails, it is tried again, spaced, without
   * end.
   */
  async connectedWith(getConfig) {
    const seq = ++this.connectSeq;
    this.timers.clearTimeout(this.configTimer);
    let raw;
    try {
      raw = await getConfig();
    } catch (err) {
      if (seq !== this.connectSeq || this.closed) return;
      const wait =
        TIMINGS.configRetry[Math.min(this.configFailures, TIMINGS.configRetry.length - 1)];
      this.configFailures += 1;
      this.logger.warn(
        `MediaMTX: configuration not read (${err?.message ?? 'error'}); next try in ${wait / 1000} s`,
      );
      // With a configuration already known, the reads go on and keep their status.
      if (!this.config) await this.setStatus(false, T.status.configUnread);
      if (seq !== this.connectSeq || this.closed) return;
      this.configTimer = this.timers.setTimeout(() => {
        this.connectedWith(getConfig).catch(() => this.logger.error('MediaMTX: start failed'));
      }, wait);
      return;
    }
    if (seq !== this.connectSeq || this.closed) return;
    this.configFailures = 0;
    await this.configure(raw, { force: false });
  }

  /** The configuration saved by the user: a refusal is lifted. */
  configUpdated(raw) {
    this.connectSeq += 1;
    this.timers.clearTimeout(this.configTimer);
    return this.configure(raw, { force: true });
  }

  configure(raw, { force }) {
    return this.enqueue(async () => {
      if (this.closed) return;
      const next = normalizeConfig(raw);
      const before = this.config;
      this.config = next;
      if (!sameAccess(before, next)) {
        this.generation += 1;
        this.timers.clearTimeout(this.readTimer);
        this.timers.clearTimeout(this.dataTimer);
        this.resetAccess();
        // Refused in this process, then changed: tried, whatever the marks say.
        if (before && this.memory.refused) this.memory.refused = null;
        await this.begin({ force });
        return;
      }
      const switched = before.detectOnDemand !== next.detectOnDemand;
      if (force || switched) this.forgetSettings();
      if (switched && this.reach === 'ok') {
        const created = createdDevices(this.gladys);
        this.updateClasses(this.snapshot, created);
        await this.publishBadges(created);
        await this.sayConnected();
        this.nudgeWidget();
      }
      if (force && this.blocked) {
        await this.begin({ force });
        return;
      }
      if (!force) {
        // Gladys may have restarted: what it keeps in memory only is sent
        // again (status, Discovery, badges). Never an old value as a new one:
        // the next read publishes the values.
        this.statusKey = null;
        this.discoveredKey = null;
        this.badges.clear();
        this.gladys.forgetPublishedStates?.();
        if (this.status) await this.setStatus(this.status.connected, this.status.message);
        await this.publishDiscovery();
        await this.publishBadges();
        this.gladys.requestWidgetRefresh(WIDGET_STREAMS);
      }
      if (before.pollMs !== next.pollMs && this.readTimer !== undefined && this.reach === 'ok') {
        this.scheduleNextRead();
      }
    });
  }

  /** Starts the reads of the current configuration (after /data is read). */
  async begin({ force }) {
    const gen = this.generation;
    const c = this.config;
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = undefined;
    if (c.error) {
      await this.setStatus(false, T.status[c.error]);
      await this.down(gen);
      return;
    }
    if (!(await this.ensureMemory())) {
      if (this.stale(gen)) return;
      await this.setStatus(false, T.status.dataUnreadable);
      this.timers.clearTimeout(this.dataTimer);
      this.dataTimer = this.timers.setTimeout(() => {
        if (!this.stale(gen)) this.enqueue(() => this.begin({ force })).catch(() => {});
      }, TIMINGS.dataRetry);
      return;
    }
    if (this.stale(gen)) return;
    const refused = this.memory.refused;
    if (refused) {
      const marks = credentialsMarks(refused.salt, c);
      if (!force && marks.every((m, i) => m === refused.marks[i])) {
        this.blocked = true;
        await this.setStatus(false, T.status.refused);
        await this.down(gen);
        return;
      }
      this.memory.refused = null;
      await this.save();
      if (this.stale(gen)) return;
    }
    this.blocked = false;
    // A pause asked by the server outlives a restart; it says nothing of another server.
    const { pause } = this.memory;
    const same = pause && addressMarks(pause.salt, c.address).every((m, i) => m === pause.marks[i]);
    const wait = same ? pause.until - this.now() : 0;
    if (wait > 0) {
      this.pausedUntilMono = this.mono() + wait;
      await this.setStatus(false, T.status.paused);
      await this.down(gen);
      this.scheduleRead(wait);
      return;
    }
    const last = this.memory.lastReadAt;
    const delay = force || last === null ? 0 : clamp(last + c.pollMs - this.now(), 0, c.pollMs);
    await this.setStatus(false, T.status.connecting);
    if (!this.stale(gen)) this.scheduleRead(delay);
  }

  shutdown() {
    this.closed = true;
    this.generation += 1;
    this.connectSeq += 1;
    this.controller.abort();
    for (const h of [this.readTimer, this.dataTimer, this.configTimer]) this.timers.clearTimeout(h);
  }

  // --- Reads -------------------------------------------------------------------------

  scheduleRead(delay) {
    if (this.closed) return;
    const gen = this.generation;
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = this.timers.setTimeout(
      () => {
        this.readTimer = undefined;
        this.read(gen).catch((err) => this.logger.error(`MediaMTX: read failed (${err?.message})`));
      },
      Math.max(0, delay),
    );
  }

  /** One interval after the start of the last read (the real period). */
  scheduleNextRead() {
    const { pollMs } = this.config;
    const since = this.lastReadMono === null ? pollMs : this.mono() - this.lastReadMono;
    this.scheduleRead(clamp(pollMs - since, 0, pollMs));
  }

  /** One read (a read in progress is joined, never doubled). */
  read(gen) {
    if (this.readPromise) return this.readPromise;
    const run = this.readOnce(gen)
      .catch((err) => this.crashed(err, gen))
      .finally(() => {
        if (this.readPromise === run) this.readPromise = null;
      });
    this.readPromise = run;
    return run;
  }

  /** Not foreseen: said, and the reads go on. */
  async crashed(err, gen) {
    this.logger.error(`MediaMTX: read failed (${err?.message})`);
    if (this.stale(gen)) return;
    this.scheduleRead(this.config.pollMs);
    await this.setStatus(false, T.status.failed(err));
    await this.down(gen);
  }

  async readOnce(gen) {
    if (this.stale(gen) || this.blocked) return;
    const mono = this.mono();
    if (mono < this.pausedUntilMono) {
      this.scheduleRead(this.pausedUntilMono - mono);
      return;
    }
    this.timers.clearTimeout(this.readTimer);
    this.readTimer = undefined;
    this.lastReadMono = mono;
    // Kept BEFORE the read: a restart never reads sooner than the interval.
    this.memory.lastReadAt = this.now();
    await this.save();
    if (this.stale(gen)) return;
    let snapshot;
    try {
      snapshot = await this.fetchStreams(gen);
    } catch (err) {
      if (!this.stale(gen)) await this.failed(err, gen);
      return;
    }
    if (this.stale(gen)) return;
    // A pause asked there holds every read, but hides nothing of this one.
    const pause = await this.fetchDemand(gen, snapshot);
    if (this.stale(gen)) return;
    if (!pause && this.version === null) await this.fetchVersion();
    if (this.stale(gen)) return;
    await this.apply(snapshot, gen);
    if (this.stale(gen)) return;
    if (pause) await this.failed(pause, gen);
    else this.scheduleNextRead();
  }

  async get(path) {
    const { address, username, password, fingerprint } = this.config;
    const { signal } = this.controller;
    return parseAnswer(
      await this.request(address, { path, username, password, fingerprint, signal }),
    );
  }

  /** Every page of a list, one request at a time: { items, complete }. */
  async list(gen, route) {
    const items = [];
    let itemCount = null;
    let steady = true;
    for (let page = 0; page < LIMITS.MAX_PAGES; page += 1) {
      const answer = parsePage(
        await this.get(`${route}?itemsPerPage=${LIMITS.PAGE_ITEMS}&page=${page}`),
      );
      items.push(...answer.items);
      // Paths came or went between two pages: one may have slipped through.
      itemCount ??= answer.itemCount;
      steady &&= answer.itemCount === itemCount;
      if (this.stale(gen)) return { items, complete: false };
      if (page + 1 >= answer.pageCount) {
        return { items, complete: steady && items.length >= answer.itemCount };
      }
    }
    return { items, complete: false };
  }

  /** The list of the paths (primary: its failure is the failure of the read). */
  async fetchStreams(gen) {
    const { items, complete } = await this.list(gen, PATHS.STREAMS);
    const paths = new Map();
    let skipped = 0;
    let readable = true;
    for (const item of items) {
      const path = parsePath(item);
      if (path) {
        if (!path.redirect) paths.set(path.name, path);
        continue;
      }
      skipped += 1;
      // A name this integration does not take hides nothing; a damaged entry may.
      if (typeof item?.name !== 'string' || validName(item.name)) readable = false;
    }
    return { at: this.mono(), paths, complete: complete && readable, skipped };
  }

  /**
   * Which streams without video are on demand. Their settings are read only for
   * that, one path at a time: the first time a stream is seen without video,
   * then once each time it stops (the decision rests on it). Only for the
   * streams added to Gladys, and for all when the server is (it counts the
   * ones offline). What cannot be read stays "not known": no event.
   * Returns the error that asks for a pause, if any. Never throws.
   */
  async fetchDemand(gen, { paths, complete }) {
    if (!this.config.detectOnDemand) return null;
    const created = createdDevices(this.gladys);
    const wanted = new Set();
    const look = (name, path, confName) => {
      if (path?.live) this.wasLive.add(name);
      // With a picture ("offline" included): not on demand, nothing to ask.
      if (path?.available) return;
      const stopped = this.wasLive.delete(name);
      const back = Boolean(path) && this.gone.delete(confName);
      if (stopped || back) this.demand.delete(confName);
      if (!this.demand.has(confName)) wanted.add(confName);
    };
    for (const { name } of created.streams) {
      const path = paths.get(name);
      const confName = path ? path.confName : this.entry(name).confName;
      if (path || (complete && confName !== null)) look(name, path, confName);
    }
    if (created.server) for (const path of paths.values()) look(path.name, path, path.confName);
    if (complete) {
      for (const name of this.wasLive) if (!paths.has(name)) this.wasLive.delete(name);
    }
    const mono = this.mono();
    if (this.settingsRefused && mono < this.settingsRefused.until) return null;
    const ready = [...wanted].filter((c) => !(mono < this.settingsRetry.get(c)));
    const listed = new Set([...paths.values()].map((p) => p.confName));
    for (const confName of ready.slice(0, LIMITS.SETTINGS_PER_READ)) {
      let onDemand = null;
      let error = null;
      try {
        onDemand = parseDemand(await this.get(settingsRoute(confName)), confName);
      } catch (err) {
        error = err;
      }
      // Another server, or the option turned off meanwhile.
      if (this.stale(gen) || !this.config.detectOnDemand) return null;
      if (onDemand !== null) {
        this.demand.set(confName, onDemand);
        this.settingsRefused = null;
        continue;
      }
      if (error?.missing) {
        // Taken out of MediaMTX with its settings: not on demand, gone.
        if (!listed.has(confName)) {
          this.demand.set(confName, false);
          this.gone.add(confName);
        }
        continue;
      }
      this.logger.debug?.(
        `MediaMTX: settings of a path not read (${error?.message ?? 'not understood'})`,
      );
      if (error?.status === 429 || error?.retryAfter !== undefined) return error;
      const until = mono + TIMINGS.settingsRetry;
      if ([401, 403, 404].includes(error?.status)) {
        this.settingsRefused = { status: error.status, until };
        return null;
      }
      // A server error or a cut connection: asked again at the next read.
      if (error?.status >= 500) continue;
      const answered = !error || ['http', 'format', 'size', 'redirect'].includes(error.kind);
      if (!answered) return null;
      this.settingsRetry.set(confName, until);
    }
    return null;
  }

  /** Secondary (a server before /v3/info answers 404): the version is only shown. */
  async fetchVersion() {
    try {
      this.version = parseVersion(await this.get(PATHS.INFO)) ?? '';
    } catch (err) {
      if (err?.status === 404) this.version = '';
      this.logger.debug?.(`MediaMTX: version not read (${err?.message})`);
    }
  }

  async apply(snapshot, gen) {
    const before = this.snapshot;
    const created = createdDevices(this.gladys);
    this.updateRates(before, snapshot);
    this.updateClasses(snapshot, created);
    this.snapshot = snapshot;
    if (this.reach !== 'ok') {
      this.logger.info(
        `MediaMTX ${this.version || ''} read at ${this.config.address.base}: ${snapshot.paths.size} stream(s)`,
      );
    }
    this.reach = 'ok';
    this.retryDelay = null;
    await this.publishDiscovery();
    await this.publishStates(this.statesOf(created));
    if (this.stale(gen)) return;
    await this.publishBadges(created);
    if (this.stale(gen)) return;
    await this.sayConnected();
    this.nudgeWidget();
    if (this.stale(gen)) return;
    await this.tellScenes(created, gen);
  }

  updateRates(before, snapshot) {
    const elapsed = before ? snapshot.at - before.at : 0;
    // Further apart than that (an outage): an average, not the current rate.
    const maxGap = 3 * this.config.pollMs;
    this.rates = new Map();
    for (const path of snapshot.paths.values()) {
      const old = before?.paths.get(path.name);
      const of = (key) => rate(old, path, key, elapsed, maxGap);
      this.rates.set(path.name, {
        // Without video, MediaMTX may count the "offline" picture it plays itself.
        // (the first read after that is not a rate of the camera either).
        in: path.live ? (old?.live ? of('bytesIn') : null) : 0,
        out: path.available ? of('bytesOut') : 0,
      });
    }
  }

  /** The status of a server that answers, with what Gladys cannot see there. */
  sayConnected() {
    const unsure = [...this.classes.values()].filter((c) => c === CLASSES.UNSURE).length;
    let blind = null;
    if (!this.config.detectOnDemand) blind = T.blind.off;
    else if (this.settingsRefused) blind = T.blind.refused(this.settingsRefused.status);
    else if (unsure > 0) blind = T.blind.some(unsure);
    return this.setStatus(true, T.status.ok({ version: this.version, ...this.counts(), blind }));
  }

  updateClasses(snapshot, created) {
    const classes = new Map();
    for (const path of snapshot.paths.values()) {
      classes.set(path.name, classify(path, snapshot.complete, this.demand.get(path.confName)));
    }
    for (const { name } of created.streams) {
      const entry = this.entry(name);
      const path = snapshot.paths.get(name);
      // Not in the list: its settings are found by the name they had.
      if (path) entry.confName = path.confName;
      else {
        classes.set(name, classify(undefined, snapshot.complete, this.demand.get(entry.confName)));
      }
    }
    this.classes = classes;
  }

  /** What is kept in /data about a stream. */
  entry(name) {
    let entry = this.memory.streams.get(name);
    if (!entry) {
      if (this.memory.streams.size >= LIMITS.KEPT_STREAMS) {
        const added = new Set(createdDevices(this.gladys).streams.map((s) => s.name));
        for (const kept of this.memory.streams.keys()) {
          if (!added.has(kept)) this.memory.streams.delete(kept);
        }
      }
      entry = { told: null, confName: null };
      this.memory.streams.set(name, entry);
    }
    return entry;
  }

  counts() {
    const { paths, skipped } = this.snapshot;
    const live = [...paths.values()].filter((p) => p.live).length;
    return {
      live,
      total: paths.size,
      hidden: skipped + Math.max(0, paths.size - LIMITS.DISCOVERED),
    };
  }

  /** A read failed: a refusal (final), a pause, or another try, further and further apart. */
  async failed(err, gen) {
    const { username, pollMs } = this.config;
    this.logger.warn(`MediaMTX: read failed (${err?.message ?? 'error'})`);
    let status;
    let delay = null;
    if (err?.status === 401 && username) {
      this.blocked = true;
      const salt = newSalt();
      this.memory.refused = { salt, marks: credentialsMarks(salt, this.config) };
      await this.save();
      status = T.status.refused;
    } else if (err?.status === 429 || err?.retryAfter !== undefined) {
      delay = clamp(err.retryAfter ?? TIMINGS.pauseMin, TIMINGS.pauseMin, TIMINGS.pauseMax);
      this.pausedUntilMono = this.mono() + delay;
      const salt = newSalt();
      const marks = addressMarks(salt, this.config.address);
      this.memory.pause = { until: this.now() + delay, salt, marks };
      await this.save();
      status = T.status.paused;
    } else {
      delay = this.retryDelay ?? pollMs;
      this.retryDelay = Math.min(delay * 2, Math.max(pollMs, TIMINGS.retryMax));
      status = err?.status === 401 ? T.status.needsUser : T.status.failed(err);
    }
    if (this.stale(gen)) return;
    await this.setStatus(false, status);
    await this.down(gen);
    if (delay !== null && !this.stale(gen)) this.scheduleRead(delay);
  }

  /** The server cannot be read: every device says so, no value is published. */
  async down(gen) {
    if (this.stale(gen)) return;
    this.reach = 'down';
    this.version = null;
    // Two reads in a row: a failed one in between starts the count again.
    this.misses.clear();
    await this.publishBadges();
    this.nudgeWidget();
  }

  // --- Gladys: Discovery, states, badges, widget ---------------------------------------

  /** What is known, never a read sooner than the interval. Never throws. */
  async publishDiscovery() {
    if (!this.snapshot) return;
    const names = [...this.snapshot.paths.keys()]
      .sort((a, b) => a.localeCompare(b, 'en'))
      .slice(0, LIMITS.DISCOVERED);
    const key = JSON.stringify(names);
    if (key === this.discoveredKey) return;
    const devices = [
      buildServerDevice(this.gladys),
      ...names.map((name) => buildStreamDevice(this.gladys, name)),
    ];
    try {
      await this.gladys.publishDiscoveredDevices(devices);
      this.discoveredKey = key;
    } catch (err) {
      this.logger.warn(`MediaMTX: Discovery not published (${err?.message})`);
    }
  }

  /** The scan button: published again even when nothing changed. */
  scan() {
    this.discoveredKey = null;
    return this.publishDiscovery();
  }

  /** The states of the last read, for the created devices: { main, optional }. */
  statesOf({ server, streams }) {
    const main = [];
    const optional = [];
    const push = (list, id, state) => {
      if (state !== null && state !== undefined) {
        list.push({ device_feature_external_id: id, state });
      }
    };
    const { paths, complete } = this.snapshot;
    for (const { name } of streams) {
      const path = paths.get(name);
      // Not in a list read only in part: nothing is known.
      if (!path && !complete) continue;
      const ids = streamIds(this.gladys, name);
      const r = this.rates.get(name) ?? { in: 0, out: 0 };
      push(main, ids.feature(FEATURES.LIVE), path?.live ? 1 : 0);
      push(optional, ids.feature(FEATURES.READERS), path ? path.readers : 0);
      push(optional, ids.feature(FEATURES.RATE_IN), r.in);
      push(optional, ids.feature(FEATURES.RATE_OUT), r.out);
    }
    if (server && complete) {
      const ids = serverIds(this.gladys);
      /** The sum, or null as soon as one value is not known. */
      const sum = (values) => values.reduce((a, v) => (a === null || v === null ? null : a + v), 0);
      const all = [...paths.values()];
      const classes = all.map((p) => this.classes.get(p.name));
      push(main, ids.feature(FEATURES.STREAMS_LIVE), all.filter((p) => p.live).length);
      push(
        main,
        ids.feature(FEATURES.STREAMS_OFFLINE),
        classes.includes(CLASSES.UNSURE)
          ? null
          : classes.filter((c) => c === CLASSES.OFFLINE).length,
      );
      const rates = [...this.rates.values()];
      push(optional, ids.feature(FEATURES.READERS), sum(all.map((p) => p.readers)));
      push(optional, ids.feature(FEATURES.RATE_IN), sum(rates.map((r) => r.in)));
      push(optional, ids.feature(FEATURES.RATE_OUT), sum(rates.map((r) => r.out)));
    }
    return { main, optional };
  }

  /**
   * Within the budget of states per minute: live or not first. What does not
   * fit waits for the next read; the starting point turns, so no stream is
   * always the one left out. Never throws.
   */
  async publishStates({ main, optional }) {
    this.turn += 1;
    const left = this.budget.remaining();
    const all = [...rotate(main, this.turn * 97), ...rotate(optional, this.turn * 97)];
    const list = all.slice(0, left);
    if (all.length > list.length) {
      this.logger.debug?.(`MediaMTX: ${all.length - list.length} state(s) left for the next read`);
    }
    if (list.length === 0) return;
    try {
      const result = await this.gladys.publishChangedStates(list);
      this.budget.record(result?.count ?? list.length);
    } catch (err) {
      this.logger.warn(`MediaMTX: states not published (${err?.message})`);
    }
  }

  /** The badge of each created device, sent when it changed. Never throws. */
  async publishBadges(created = createdDevices(this.gladys)) {
    if (this.reach === 'unknown') return;
    const local = { transport: 'local' };
    const of = (name) => {
      if (this.reach === 'down') {
        return { transport: 'unreachable', degraded: true, message: T.transport.down };
      }
      const message = {
        [CLASSES.OFFLINE]: T.transport.offline,
        [CLASSES.REMOVED]: T.transport.removed,
        [CLASSES.UNSURE]: T.transport.unsure,
      }[name === null ? null : this.classes.get(name)];
      return message ? { transport: 'local', degraded: true, message } : local;
    };
    const entries = created.streams.map((s) => ({ external_id: s.externalId, ...of(s.name) }));
    if (created.server) {
      const uncounted =
        this.reach === 'ok' &&
        [...this.snapshot.paths.keys()].some((n) => this.classes.get(n) === CLASSES.UNSURE);
      entries.push({
        external_id: created.server,
        ...of(null),
        ...(uncounted ? { degraded: true, message: T.transport.uncounted } : {}),
      });
    }
    const changed = entries.filter((e) => this.badges.get(e.external_id) !== JSON.stringify(e));
    for (let i = 0; i < changed.length; i += LIMITS.TRANSPORTS_PER_REQUEST) {
      const part = changed.slice(i, i + LIMITS.TRANSPORTS_PER_REQUEST);
      try {
        await this.gladys.publishTransports(part);
        for (const e of part) this.badges.set(e.external_id, JSON.stringify(e));
      } catch (err) {
        this.logger.warn(`MediaMTX: badges not published (${err?.message})`);
        return;
      }
    }
  }

  widget() {
    const streams = createdDevices(this.gladys).streams.map(({ name, label }) => ({
      label,
      class: this.classes.get(name) ?? CLASSES.UNKNOWN,
      readers: this.snapshot?.paths.has(name)
        ? this.snapshot.paths.get(name).readers
        : this.snapshot?.complete
          ? 0
          : null,
      rateIn: this.rates.get(name)?.in ?? null,
    }));
    return streamsWidget(this.reach, streams);
  }

  /** Open dashboards read the widget again when what it shows changed. */
  nudgeWidget() {
    const key = JSON.stringify(this.widget());
    if (key === this.widgetKey) return;
    this.widgetKey = key;
    this.gladys.requestWidgetRefresh(WIDGET_STREAMS);
  }

  // --- Scenes ---------------------------------------------------------------------------

  /**
   * The events of the last read. The first read of a stream only notes what it
   * is. A stream on demand stops by itself: never an event.
   */
  async tellScenes({ streams }, gen) {
    const due = [];
    for (const stream of streams) {
      const now = this.classes.get(stream.name) ?? CLASSES.UNKNOWN;
      // Maybe on demand, or not in a list read in part: nothing is claimed.
      if (now === CLASSES.UNKNOWN || now === CLASSES.UNSURE) continue;
      const off = now === CLASSES.OFFLINE || now === CLASSES.REMOVED;
      const misses = off ? (this.misses.get(stream.name) ?? 0) + 1 : 0;
      this.misses.set(stream.name, misses);
      if (off && misses < OFFLINE_AFTER_READS) continue;
      const entry = this.entry(stream.name);
      let next = null;
      if (off) next = 'offline';
      else if (now === CLASSES.LIVE) next = 'live';
      // A live stream that goes on standby was not cut.
      else if (entry.told === 'live') continue;
      if (next !== entry.told) due.push({ ...stream, entry, now, next });
    }
    let changed = false;
    for (const { name, externalId, entry, now, next } of due) {
      if (entry.told !== null && next !== null) {
        const answer = await this.tell(next, name, externalId, now);
        if (this.stale(gen)) return;
        // Gladys away or flooded: the others would wait for nothing. All of
        // them are tried again at the next read.
        if (answer === 'away') break;
        if (answer === 'refused') continue;
      }
      entry.told = next;
      changed = true;
    }
    if (changed) await this.save();
  }

  /** One event: 'accepted', 'refused' (this one only) or 'away' (no answer, 429, 5xx). */
  async tell(next, name, externalId, now) {
    const offline = next === 'offline';
    const data = { stream: externalId, name };
    if (offline) data.reason = now === CLASSES.REMOVED ? REASONS.REMOVED : REASONS.NO_VIDEO;
    try {
      await this.gladys.publishSceneEvent(offline ? TRIGGERS.OFFLINE : TRIGGERS.ONLINE, data);
      this.logger.info(`MediaMTX: ${name} is ${offline ? 'offline' : 'live again'}`);
      return 'accepted';
    } catch (err) {
      this.logger.warn(`MediaMTX: event not accepted by Gladys (${err?.message}); tried again`);
      return err?.status >= 400 && err.status < 500 && err.status !== 429 ? 'refused' : 'away';
    }
  }

  // --- Devices created, updated or deleted in Gladys ------------------------------------

  async deviceCreated(device) {
    const name = streamNameOf(this.gladys, device?.external_id);
    // Added (again): what was told of an older device is forgotten.
    if (name !== null) this.memory.streams.delete(name);
    await this.deviceUpdated(device);
  }

  /** The values of a device, only when the last read is recent. */
  async deviceUpdated(device) {
    const externalId = device?.external_id;
    const { server, streams } = createdDevices(this.gladys);
    const mine = {
      server: server === externalId ? server : null,
      streams: streams.filter((s) => s.externalId === externalId),
    };
    if (!mine.server && mine.streams.length === 0) return;
    this.badges.delete(externalId);
    if (this.reach === 'ok' && this.mono() - this.snapshot.at < this.config.pollMs) {
      for (const { name } of mine.streams) {
        if (!this.classes.has(name)) {
          this.classes.set(name, classify(undefined, this.snapshot.complete, undefined));
        }
      }
      await this.publishStates(this.statesOf(mine));
    }
    await this.publishBadges(mine);
    this.nudgeWidget();
  }

  async deviceDeleted(device) {
    const name = streamNameOf(this.gladys, device?.external_id);
    this.badges.delete(device?.external_id);
    if (name === null) return;
    this.misses.delete(name);
    if (this.memory.streams.delete(name)) await this.save();
    this.nudgeWidget();
  }

  // --- Configuration button -------------------------------------------------------------

  /**
   * "Test the connection": a refusal is lifted (the user asked), then a read
   * now, unless the last one is younger than the interval. Which streams are on
   * demand is asked again too.
   */
  testConnection() {
    const run = this.enqueue(async () => {
      const c = this.config;
      if (!c) throw new Error(T.errors.notConnected);
      const gen = this.generation;
      const wasBlocked = this.blocked;
      this.forgetSettings();
      if (wasBlocked || (this.memoryState !== 'loaded' && !c.error)) {
        await this.begin({ force: true });
      }
      if (this.stale(gen)) throw new Error(T.errors.configChanged);
      const recent =
        !wasBlocked && this.lastReadMono !== null && this.mono() - this.lastReadMono < c.pollMs;
      const usable = !c.error && !this.blocked && this.memoryState === 'loaded';
      if (usable && (!recent || this.readPromise)) await this.read(gen);
      if (this.stale(gen)) throw new Error(T.errors.configChanged);
      if (this.reach === 'ok') {
        return recent ? T.test.recent(this.counts()) : T.test.ok(this.counts());
      }
      throw new Error(this.status?.message?.en ?? T.errors.notConnected);
    });
    return this.within(run, TIMINGS.testBudget, T.errors.testTooLong);
  }
}
