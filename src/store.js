// -----------------------------------------------------------------------------
// What must survive a restart, in /data (the only writable place of the
// container), in one small JSON file readable by the container user only:
//   - a user name and password MediaMTX refused, as two salted 8-bit marks
//     (they only say "the same ones were refused");
//   - the end of a pause asked by the server, the time of the last read;
//   - per stream added to Gladys, its path name and the last thing the scenes
//     were told (live or offline), so a cut during a restart is not lost.
// No password, no address.
//
// `load()` tells "no file" (null) from "a file that cannot be read" (throws):
// an unreadable /data is never taken for an empty one. A file whose content is
// damaged will not get better: it is set aside (`.bad`) and counts as none.
// Writes go one at a time (temporary file, then rename).
// -----------------------------------------------------------------------------

import { createHash, randomBytes } from 'node:crypto';
import { lstat, readFile, rename, writeFile } from 'node:fs/promises';
import { LIMITS, STATE_FILE, TIMINGS } from './constants.js';

const MAX_SIZE = 512 * 1024;
const files = { lstat, readFile, rename, writeFile };

/** @param {typeof files} [fs] the file system (tests inject failures) */
export function fileStore(path = STATE_FILE, fs = files) {
  let chain = Promise.resolve();
  const setAside = async () => {
    await fs.rename(path, `${path}.bad`);
    return null;
  };
  const unreadable = (err) =>
    new Error(`state file unreadable (${err?.code ?? 'error'})`, { cause: err });
  return {
    async load() {
      let info;
      try {
        info = await fs.lstat(path);
      } catch (err) {
        if (err?.code === 'ENOENT') return null;
        throw unreadable(err);
      }
      // A FIFO, a device or a directory is never opened.
      if (!info.isFile()) throw new Error('state file unreadable (not a regular file)');
      if (info.size > MAX_SIZE) return setAside();
      let content;
      try {
        content = await fs.readFile(path, 'utf8');
      } catch (err) {
        throw unreadable(err);
      }
      try {
        return JSON.parse(content);
      } catch {
        return setAside();
      }
    },
    save(data) {
      const content = JSON.stringify(data);
      const write = chain.then(async () => {
        await fs.writeFile(`${path}.tmp`, content, { mode: 0o600 });
        await fs.rename(`${path}.tmp`, path);
      });
      chain = write.catch(() => {});
      return write;
    },
  };
}

/** For the tests: the same JSON round trip; `failLoad`, `failSave`, `hangLoad`, `hangSave` break it. */
export function memoryStore(initial = null) {
  const copy = (v) => JSON.parse(JSON.stringify(v));
  return {
    data: copy(initial),
    saves: 0,
    loads: 0,
    async load() {
      this.loads += 1;
      if (this.hangLoad) return new Promise(() => {});
      if (this.failLoad) throw new Error('state file unreadable (EIO)');
      return copy(this.data);
    },
    async save(data) {
      this.saves += 1;
      if (this.hangSave) return new Promise(() => {});
      if (this.failSave) throw new Error('EROFS');
      this.data = copy(data);
    },
  };
}

/** Two 8-bit marks of an account with a salt: never enough to find the password. */
export const credentialsMarks = (salt, { address, username, password }) =>
  ['a', 'b'].map(
    (label) =>
      createHash('sha256')
        .update(`${label}\n${salt}\n${address?.base}\n${username}\n${password}`, 'utf8')
        .digest()[0],
  );

export const newSalt = () => randomBytes(8).toString('hex');

export const emptyMemory = () => ({
  refused: null,
  pausedUntil: null,
  lastReadAt: null,
  /** path name -> { told: 'live' | 'offline' | null, onDemand: boolean } */
  streams: new Map(),
});

const isByte = (v) => Number.isInteger(v) && v >= 0 && v < 256;

/** Repaired and bounded. A date in the future is not trusted. */
export function normalizeMemory(raw, now) {
  const data = raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {};
  const out = emptyMemory();
  const r = data.refused;
  if (/^[0-9a-f]{16}$/.test(r?.salt) && Array.isArray(r.marks) && r.marks.length === 2) {
    if (r.marks.every(isByte)) out.refused = { salt: r.salt, marks: [...r.marks] };
  }
  if (Number.isFinite(data.pausedUntil) && data.pausedUntil > now) {
    out.pausedUntil = Math.min(data.pausedUntil, now + TIMINGS.pauseMax);
  }
  if (Number.isFinite(data.lastReadAt)) out.lastReadAt = Math.min(data.lastReadAt, now);
  for (const entry of Array.isArray(data.streams) ? data.streams : []) {
    if (out.streams.size >= LIMITS.KEPT_STREAMS) break;
    if (typeof entry?.name !== 'string' || entry.name.length > LIMITS.NAME_LENGTH) continue;
    out.streams.set(entry.name, {
      told: ['live', 'offline'].includes(entry.told) ? entry.told : null,
      onDemand: entry.onDemand === true,
    });
  }
  return out;
}

/** The JSON form of the memory. */
export const serializeMemory = (memory) => ({
  ...memory,
  streams: [...memory.streams].map(([name, entry]) => ({
    name,
    told: entry.told,
    onDemand: entry.onDemand,
  })),
});
