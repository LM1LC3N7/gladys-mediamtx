// -----------------------------------------------------------------------------
// The answers of the Control API of MediaMTX -> values (pure). Written after
// api/openapi.yaml of MediaMTX v1.23.0 and the answers of real servers
// (1.23.0 and 1.9.3): nothing of MediaMTX is copied.
//
// Only what is needed is kept. The settings of a path may hold the address of
// the camera with its password (`rtsp://user:pass@...`): of them, only "on
// demand or not" leaves this file, and a parse error never quotes them.
// -----------------------------------------------------------------------------

import { CLASSES, LIMITS, PATHS } from './constants.js';
import { MediamtxError, retryAfterOf } from './http.js';

const isObject = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const count = (v) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);

/** The 404 of MediaMTX for a name without settings, not the one of an unknown route or of a proxy. */
function saysMissing(body) {
  try {
    return JSON.parse(body)?.error === 'path configuration not found';
  } catch {
    return false;
  }
}

/** The JSON object of an answer, or the MediamtxError it is. */
export function parseAnswer({ status, headers = {}, body }) {
  if (status >= 300 && status < 400) {
    throw new MediamtxError('redirect', `redirection (HTTP ${status})`, { status });
  }
  if (status !== 200) {
    const retryAfter =
      status === 429 || status >= 500
        ? retryAfterOf(headers['retry-after'], headers.date)
        : undefined;
    const missing = status === 404 && saysMissing(body);
    throw new MediamtxError('http', `HTTP ${status}`, { status, retryAfter, missing });
  }
  let json;
  try {
    json = JSON.parse(body);
  } catch {
    // The error of JSON.parse quotes the text: never passed on.
    json = undefined;
  }
  if (!isObject(json)) throw new MediamtxError('format', 'not an answer of MediaMTX');
  return json;
}

/** One page of a list: { items, itemCount, pageCount }. */
export function parsePage(json) {
  const { items, itemCount, pageCount } = json;
  if (!Array.isArray(items) || !Number.isInteger(itemCount) || !Number.isInteger(pageCount)) {
    throw new MediamtxError('format', 'not a list of MediaMTX');
  }
  return { items, itemCount, pageCount };
}

/** A path name MediaMTX accepts, short enough for an external id. */
export const validName = (name) =>
  typeof name === 'string' &&
  name.length <= LIMITS.NAME_LENGTH &&
  /^[0-9a-zA-Z_\-/.~:]+$/.test(name);

/**
 * One path. `live`: video arrives now. MediaMTX says it with two flags that
 * mislead alone: `online` is true for a camera never reached, `available` is
 * true for an "always available" path that plays its "offline" picture. Both
 * are needed. Older servers only have `ready`.
 */
export function parsePath(item) {
  if (!isObject(item) || !validName(item.name)) return null;
  const available = typeof item.available === 'boolean' ? item.available : item.ready;
  if (typeof available !== 'boolean') return null;
  return {
    name: item.name,
    confName: typeof item.confName === 'string' ? item.confName : item.name,
    available,
    live: available && item.online !== false,
    /** A new value = new counters (they restart with the stream). */
    since: String(item.availableTime ?? item.readyTime ?? ''),
    readers: count(item.readerCount) ?? (Array.isArray(item.readers) ? item.readers.length : null),
    bytesIn: count(item.inboundBytes) ?? count(item.bytesReceived),
    bytesOut: count(item.outboundBytes) ?? count(item.bytesSent),
    /** A redirection to another address: never a stream of its own. */
    redirect: item.source?.type === 'redirect',
  };
}

/** The route of the settings of one path; its name may be an expression (`~^cam/(.+)$`). */
export const settingsRoute = (confName) =>
  `${PATHS.CONFIG}/${confName.split('/').map(encodeURIComponent).join('/')}`;

/** The settings of a path -> is it on demand (no video until somebody watches)? null: not said. */
export const parseDemand = (json, confName) =>
  json.name === confName && typeof json.sourceOnDemand === 'boolean'
    ? json.sourceOnDemand ||
      (typeof json.runOnDemand === 'string' && json.runOnDemand.trim() !== '')
    : null;

export const parseVersion = (json) =>
  typeof json.version === 'string' && /^v?\d[\w.+-]{0,30}$/.test(json.version)
    ? json.version
    : null;

/**
 * What a stream is, from a read.
 * @param {object | undefined} path the path, if the list holds it
 * @param {boolean} complete the whole list was read (else a missing path proves nothing)
 * @param {boolean | undefined} onDemand undefined: not known
 */
export function classify(path, complete, onDemand) {
  if (path?.live) return CLASSES.LIVE;
  // The "offline" picture: MediaMTX refuses `alwaysAvailable` on a path on demand.
  if (path?.available) return CLASSES.OFFLINE;
  if (!path && !complete) return CLASSES.UNKNOWN;
  if (onDemand === undefined) return CLASSES.UNSURE;
  if (onDemand) return CLASSES.STANDBY;
  return path ? CLASSES.OFFLINE : CLASSES.REMOVED;
}

/**
 * The rate between two reads, in whole kilobits per second; null when it is
 * not known (first read, counters restarted, reads too far apart).
 */
export function rate(before, now, key, elapsedMs, maxGapMs) {
  if (!before || before.since !== now.since || elapsedMs < 1000 || elapsedMs > maxGapMs)
    return null;
  const a = before[key];
  const b = now[key];
  if (a === null || b === null || b < a) return null;
  return Math.round(((b - a) * 8) / elapsedMs);
}
