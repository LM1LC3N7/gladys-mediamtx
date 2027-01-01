// Mutation checks of the guards: each mutant breaks one guard in a copy of the
// repository and must make a test fail (never hang: the whole process group is
// killed at the deadline). One at a time. Usage, from the repository:
//   memcap node scripts/mutants.mjs "$(mktemp -d)" [name filter]
// The directory given is the agent's own; it is emptied of each copy after use.
// node_modules is copied (never linked) into each copy; `.git` is left out by
// its exact name (`.github` is kept).

import { spawn } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';

const REPO = resolve(new URL('..', import.meta.url).pathname);
const A = 'test/app.test.js';
const S = 'test/scenes.test.js';
const U = 'test/units.test.js';
const H = 'test/http.test.js';
const ALL = [
  A,
  S,
  U,
  H,
  'test/realclock.test.js',
  'test/manifest.test.js',
  'test/encoding.test.js',
  'test/release.test.js',
];
const APP = 'src/app.js';
const MTX = 'src/mediamtx.js';
const HTTP = 'src/http.js';

/** [name, file, from (found exactly once), to, test files]. */
export const MUTANTS = [
  ['live needs online', MTX, 'available && item.online !== false', 'available', [U, A]],
  ['partial list proves nothing', MTX, 'if (!path && !complete)', 'if (false)', [U]],
  ['on demand is standby', MTX, 'if (onDemand) return CLASSES.STANDBY;', '', [A]],
  ['settings unknown', MTX, 'if (onDemand === undefined) return CLASSES.UNSURE;', '', [S]],
  ['offline picture is a cut', MTX, 'if (path?.available) return CLASSES.OFFLINE;', '', [A, U]],
  ['settings of another path', MTX, 'json.name === confName && ', '', [U]],
  ['settings not said', MTX, "&& typeof json.sourceOnDemand === 'boolean'", '', [U]],
  ['path taken out is no refusal', MTX, 'status === 404 && saysMissing(body)', 'false', [S]],
  ['unknown route is a refusal', MTX, 'status === 404 && saysMissing(body)', 'status === 404', [A]],
  ['counters restarted', MTX, 'before.since !== now.since ||', '', [U]],
  ['rate over an outage', MTX, '|| elapsedMs > maxGapMs', '', [U, A]],
  ['counter going down', MTX, '|| b < a', '', [U]],
  ['redirect refused', MTX, 'if (status >= 300 && status < 400)', 'if (false)', [A]],
  ['pin checked', HTTP, 'if (seen !== fingerprint)', 'if (false)', [H]],
  ['authority checked', HTTP, 'rejectUnauthorized: !fingerprint', 'rejectUnauthorized: false', [H]],
  ['size cap', HTTP, 'if (size > maxBytes)', 'if (false)', [A]],
  [
    'abort',
    HTTP,
    "const onAbort = () => settle(new MediamtxError('aborted', 'aborted'));",
    'const onAbort = () => {};',
    [H],
  ],
  ['colon in the user name', 'src/config.js', '/[:]/.test(username) ||', '', [U]],
  ['two reads before a cut', APP, 'if (off && misses < OFFLINE_AFTER_READS) continue;', '', [S]],
  ['count restarts after an outage', APP, '    this.misses.clear();\n', '', [S]],
  ['told only once accepted', APP, "if (answer === 'away') break;", '', [S]],
  ['refused event kept', APP, "if (answer === 'refused') continue;", '', [S]],
  ['standby after live is no event', APP, "else if (entry.told === 'live') continue;", '', [S]],
  [
    'first read only notes',
    APP,
    'if (entry.told !== null && next !== null)',
    'if (next !== null)',
    [S],
  ],
  [
    'settings read again on a stop',
    APP,
    'if (stopped || back) this.demand.delete(confName);',
    'if (back) this.demand.delete(confName);',
    [S],
  ],
  [
    'settings read again when a path comes back',
    APP,
    'if (stopped || back) this.demand.delete(confName);',
    'if (stopped) this.demand.delete(confName);',
    [S],
  ],
  [
    'settings read again for a live path that vanishes',
    APP,
    'if (path || (complete && confName !== null)) look(name, path, confName);',
    'if (path) look(name, path, confName);',
    [S],
  ],
  ['no settings while there is video', APP, 'if (path?.available) return;', '', [A]],
  [
    'settings known are not read again',
    APP,
    'if (!this.demand.has(confName)) wanted.add(confName);',
    'wanted.add(confName);',
    [A],
  ],
  [
    'settings of the streams added only',
    APP,
    'if (created.server) for (const path of paths.values())',
    'for (const path of paths.values())',
    [A],
  ],
  ['settings: 20 a read', APP, 'ready.slice(0, LIMITS.SETTINGS_PER_READ)', 'ready', [A]],
  ['option off: no settings', APP, 'if (!this.config.detectOnDemand) return null;', '', [A]],
  [
    'option off during a read',
    APP,
    'if (this.stale(gen) || !this.config.detectOnDemand) return null;',
    'if (this.stale(gen)) return null;',
    [A],
  ],
  ['option switched: at once', APP, "if (switched && this.reach === 'ok')", 'if (false)', [A]],
  ['option off is said', APP, 'blind = T.blind.off;', 'blind = null;', [A]],
  [
    'refused settings are said',
    APP,
    'blind = T.blind.refused(this.settingsRefused.status);',
    'blind = null;',
    [A],
  ],
  ['unsure is said', APP, 'blind = T.blind.some(unsure);', 'blind = null;', [S]],
  [
    'refused settings wait',
    APP,
    'if (this.settingsRefused && mono < this.settingsRefused.until) return null;',
    '',
    [A],
  ],
  ['refused settings asked again', APP, 'mono < this.settingsRefused.until', 'true', [A]],
  ['settings not understood wait', APP, 'this.settingsRetry.set(confName, until);', '', [A]],
  [
    'test button and saving ask the settings again',
    APP,
    'const wasBlocked = this.blocked;\n      this.forgetSettings();',
    'const wasBlocked = this.blocked;',
    [A],
  ],
  ['saving asks the settings again', APP, 'if (force || switched)', 'if (switched)', [S]],
  [
    '429 on the settings',
    APP,
    'error?.status === 429 || error?.retryAfter',
    'error?.retryAfter',
    [A],
  ],
  [
    '429 on the settings holds the reads',
    APP,
    'if (pause) await this.failed(pause, gen);\n    else',
    '',
    [A],
  ],
  [
    'unsure tells no scene',
    APP,
    'if (now === CLASSES.UNKNOWN || now === CLASSES.UNSURE) continue;',
    'if (now === CLASSES.UNKNOWN) continue;',
    [S],
  ],
  ['no count with unsure streams', APP, 'classes.includes(CLASSES.UNSURE)', 'false', [A]],
  ['count not up to date is said', APP, '...(uncounted ?', '...(false ?', [A]],
  ['steady pages', APP, 'steady &&= answer.itemCount === itemCount;', '', [A]],
  ['reads go on after an exception', APP, 'this.scheduleRead(this.config.pollMs);', '', [A]],
  ['429 of Gladys is away', APP, 'err.status < 500 && err.status !== 429', 'err.status < 500', [S]],
  ['values sent again', APP, 'this.gladys.forgetPublishedStates?.();', '', [A]],
  ['old request aborted', APP, '    this.controller?.abort();\n', '', [A]],
  [
    'rate after the offline picture',
    APP,
    "(old?.live ? of('bytesIn') : null)",
    "of('bytesIn')",
    [A],
  ],
  ['pause: floor', APP, 'TIMINGS.pauseMin, TIMINGS.pauseMax)', '0, TIMINGS.pauseMax)', [A]],
  ['pause: cap', APP, 'TIMINGS.pauseMin, TIMINGS.pauseMax)', 'TIMINGS.pauseMin, Infinity)', [A]],
  [
    'pause of another server',
    APP,
    'addressMarks(pause.salt, c.address).every((m, i) => m === pause.marks[i])',
    'true',
    [A],
  ],
  ['second mark', 'src/store.js', "['a', 'b'].map(", "['a', 'a'].map(", [U]],
  ['address in the marks', 'src/store.js', '${address?.base}\\n', '', [U]],
  [
    'deleted stream forgotten',
    APP,
    'if (this.memory.streams.delete(name)) await this.save();',
    '',
    [S],
  ],
  [
    'refusal stops',
    APP,
    'if (err?.status === 401 && username) {\n      this.blocked = true;',
    'if (err?.status === 401 && username) {',
    [A],
  ],
  ['refusal kept', APP, '!force && marks.every((m, i) => m === refused.marks[i])', 'false', [A]],
  [
    'changed account tried',
    APP,
    'if (before && this.memory.refused) this.memory.refused = null;',
    '',
    [A],
  ],
  ['pause', APP, 'if (mono < this.pausedUntilMono)', 'if (false)', [A]],
  ['pause across a restart', APP, 'if (wait > 0)', 'if (false)', [A]],
  ['interval across a restart', APP, 'force || last === null ? 0', 'true ? 0', [A]],
  ['interval for the button', APP, '(!recent || this.readPromise)', '(true)', [A]],
  ['retry spacing', APP, 'Math.min(delay * 2,', 'Math.min(delay,', [A]],
  [
    'offline picture is no rate',
    APP,
    "? of('bytesIn') : null) : 0",
    "? of('bytesIn') : null) : of('bytesIn')",
    [A],
  ],
  [
    'old values of a device',
    APP,
    "this.reach === 'ok' && this.mono() - this.snapshot.at < this.config.pollMs",
    'this.snapshot',
    [A],
  ],
  ['unreachable badge', APP, "if (this.reach === 'down') {", 'if (false) {', [A]],
  ['absent from a partial list', APP, 'if (!path && !complete) continue;', '', [A]],
  ['state budget', APP, 'const list = all.slice(0, left);', 'const list = all;', [A]],
  ['budget turns', APP, '...rotate(optional, this.turn * 97)', '...optional', [A]],
  ['one write at a time', APP, '|| this.saving) return;', ') return;', [A]],
  [
    'never over an unread /data',
    APP,
    "if (this.memoryState !== 'loaded' || this.saving) return;",
    'if (this.saving) return;',
    [A],
  ],
  [
    'damaged /data set aside',
    'src/store.js',
    '      } catch {\n        return setAside();',
    "      } catch {\n        throw new Error('bad');",
    [U],
  ],
  [
    'unreadable is not empty',
    'src/store.js',
    "if (err?.code === 'ENOENT') return null;",
    'return null;',
    [U],
  ],
  [
    'widget without old states',
    'src/widget.js',
    "if (reach === 'down') return message(T.widget.down);",
    '',
    [S, A],
  ],
  ['widget rows', 'src/widget.js', 'sorted.length > LIMITS.WIDGET_ROWS ?', 'false ?', [S]],
];

/** Mutants that cannot be killed, and why. */
const EQUIVALENT = [
  [
    'cap on Content-Length',
    HTTP,
    'Number(res.headers[',
    'only gives up sooner: the cap on the bytes received (mutant "size cap") stops the same answers',
  ],
];

function run(dir, tests, ms) {
  return new Promise((done) => {
    const { NODE_TEST_CONTEXT: _drop, ...env } = process.env;
    const child = spawn(process.execPath, ['--test', '--test-timeout=60000', ...tests], {
      cwd: dir,
      env,
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (c) => (out += c));
    child.stderr.on('data', (c) => (out += c));
    const timer = setTimeout(() => {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        // Gone already.
      }
      done({ code: 'TIMEOUT', out });
    }, ms);
    child.on('close', (code) => {
      clearTimeout(timer);
      done({ code, out });
    });
  });
}

async function main() {
  const base = process.argv[2];
  const filter = process.argv[3];
  if (!base) throw new Error('give your own temporary directory (mktemp -d)');
  const modules = join(base, 'node_modules');
  cpSync(join(REPO, 'node_modules'), modules, { recursive: true });
  // The unmodified suite first: a red baseline makes every mutant look killed.
  {
    const dir = mkdtempSync(join(base, 'baseline-'));
    try {
      cpSync(REPO, dir, {
        recursive: true,
        filter: (src) => !['.git', 'node_modules'].includes(basename(src)),
      });
      cpSync(modules, join(dir, 'node_modules'), { recursive: true });
      const { code } = await run(dir, ALL, 300_000);
      if (code !== 0) {
        console.log('baseline FAILED');
        rmSync(modules, { recursive: true, force: true });
        process.exitCode = 1;
        return;
      }
      console.log('baseline ok');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  let survived = 0;
  for (const [name, file, from, to, tests] of MUTANTS) {
    if (filter && !name.includes(filter)) continue;
    const dir = mkdtempSync(join(base, 'm-'));
    try {
      cpSync(REPO, dir, {
        recursive: true,
        filter: (src) => !['.git', 'node_modules'].includes(basename(src)),
      });
      cpSync(modules, join(dir, 'node_modules'), { recursive: true });
      const path = join(dir, file);
      const text = readFileSync(path, 'utf8');
      const n = text.split(from).length - 1;
      if (n !== 1) {
        console.log(`??       ${name}: ${n} matches`);
        survived += 1;
        continue;
      }
      writeFileSync(path, text.replace(from, to));
      const { code } = await run(dir, tests, 150_000);
      const killed = code !== 0 && code !== 'TIMEOUT';
      if (!killed) survived += 1;
      console.log(`${killed ? 'killed  ' : code === 'TIMEOUT' ? 'HANGS   ' : 'SURVIVED'} ${name}`);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
  rmSync(modules, { recursive: true, force: true });
  for (const [name, , , why] of EQUIVALENT) console.log(`equiv.   ${name}: ${why}`);
  process.exitCode = survived > 0 ? 1 : 0;
}

if (process.argv[1] === new URL(import.meta.url).pathname) await main();
