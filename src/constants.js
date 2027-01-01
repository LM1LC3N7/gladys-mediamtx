// -----------------------------------------------------------------------------
// Keys, limits and timings. The manifest keys, the trigger and widget keys and
// the external id shapes are stored in user scenes, dashboards and devices:
// never rename them (test/manifest.test.js ties them to the manifest).
// -----------------------------------------------------------------------------

export const ACTIONS = Object.freeze({ TEST: 'test_connection' });

export const TRIGGERS = Object.freeze({ OFFLINE: 'stream_offline', ONLINE: 'stream_online' });

export const WIDGET_STREAMS = 'streams';

/** `reason` of the offline trigger. */
export const REASONS = Object.freeze({
  NO_VIDEO: 'no_video', // the path exists, nothing arrives on it
  REMOVED: 'removed', // the path is no longer in MediaMTX
});

/** Device external ids: `ext:<selector>:server:main`, `ext:<selector>:stream:<encoded path>`. */
export const SERVER_TYPE = 'server';
export const SERVER_ID = 'main';
export const STREAM_TYPE = 'stream';

export const FEATURES = Object.freeze({
  LIVE: 'live',
  READERS: 'readers',
  RATE_IN: 'rate_in',
  RATE_OUT: 'rate_out',
  STREAMS_LIVE: 'streams_live',
  STREAMS_OFFLINE: 'streams_offline',
});

/** What a stream is at a read (src/mediamtx.js, `classify`). */
export const CLASSES = Object.freeze({
  LIVE: 'live',
  STANDBY: 'standby', // on demand: no video until somebody watches, normal
  OFFLINE: 'offline',
  REMOVED: 'removed',
  UNSURE: 'unsure', // no video, but it may be on demand: on standby or cut
  UNKNOWN: 'unknown',
});

/** Routes of the Control API, all read with GET (api/openapi.yaml of MediaMTX). */
export const PATHS = Object.freeze({
  INFO: '/v3/info',
  STREAMS: '/v3/paths/list',
  /** + `/<name>`: the settings of ONE path, never the whole list. */
  CONFIG: '/v3/config/paths/get',
});

/** The default `apiAddress` of MediaMTX is `:9997`. */
export const DEFAULT_PORT = 9997;

export const POLL_INTERVAL = Object.freeze({ min: 15, max: 3600, default: 30 });

export const LIMITS = Object.freeze({
  /** Gladys admits 300 states a minute per integration. */
  STATES_PER_MINUTE: 290,
  PAGE_ITEMS: 200,
  MAX_PAGES: 10,
  /** Settings of paths read at one read; the others wait for the next one. */
  SETTINGS_PER_READ: 20,
  /** One answer: 200 paths are about 200 KB. */
  ANSWER_BYTES: 4 * 1024 * 1024,
  NAME_LENGTH: 150,
  /** Streams offered in the Discovery. */
  DISCOVERED: 200,
  TRANSPORTS_PER_REQUEST: 100,
  WIDGET_ROWS: 10,
  /** Streams remembered in /data. */
  KEPT_STREAMS: 1000,
});

export const TIMINGS = Object.freeze({
  connectTimeout: 4_000,
  /** MediaMTX waits up to 4 s before answering a refused login. */
  readTimeout: 10_000,
  /** No byte for this long during an answer: given up. */
  idleTimeout: 8_000,
  /** Settings refused or not understood: asked again after this long, if still needed. */
  settingsRetry: 60 * 60_000,
  retryMax: 5 * 60_000,
  pauseMin: 60_000,
  pauseMax: 6 * 3600_000,
  configRetry: Object.freeze([5_000, 15_000, 30_000, 60_000]),
  /** /data unreadable: read again on its own timer. */
  dataRetry: 10_000,
  dataWait: 2_000,
  /** The test button answers within this delay. */
  testBudget: 25_000,
});

/** Reads in a row without video before `stream_offline` (MediaMTX retries a camera every 5 s). */
export const OFFLINE_AFTER_READS = 2;

export const STATE_FILE = '/data/mediamtx-state.json';
