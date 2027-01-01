// -----------------------------------------------------------------------------
// The configuration the user fills (manifest `config_schema`), normalized.
// -----------------------------------------------------------------------------

import { DEFAULT_PORT, POLL_INTERVAL } from './constants.js';

/** Mirrors the defaults of the manifest (test/manifest.test.js). */
export const DEFAULT_CONFIG = Object.freeze({
  url: '',
  username: '',
  password: '',
  fingerprint: '',
  detect_on_demand: true,
  poll_interval: POLL_INTERVAL.default,
});

// eslint-disable-next-line no-control-regex
const CONTROL = /[\u0000-\u001f\u007f]/;
const text = (value) => (typeof value === 'string' ? value.trim() : '');

/**
 * The address of the Control API: `http(s)://host[:port][/path]`, port 9997
 * when none is typed (MediaMTX's own). Credentials in the address are refused:
 * they have their own fields, and an address ends up in the logs.
 *   -> { base, protocol, host, port, path } or { error }
 */
export function parseAddress(value) {
  const raw = text(value);
  if (!raw) return { error: 'empty' };
  if (raw.length > 500 || CONTROL.test(raw)) return { error: 'invalid' };
  const full = /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `http://${raw}`;
  let url;
  try {
    url = new URL(full);
  } catch {
    return { error: 'invalid' };
  }
  if (url.username || url.password) return { error: 'credentials' };
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return { error: 'invalid' };
  if (url.search || url.hash || !url.hostname) return { error: 'invalid' };
  const host = url.hostname.toLowerCase().replace(/^\[(.*)\]$/, '$1');
  if (
    host === '0.0.0.0' ||
    host === '::' ||
    host === '255.255.255.255' ||
    /^(22[4-9]|23\d)\./.test(host) ||
    /^ff[0-9a-f]{2}:/.test(host)
  ) {
    return { error: 'invalid' };
  }
  // `new URL` drops a default port that was typed (":80"): read it from the text.
  const typed = /^[a-z]+:\/\/(?:\[[^\]]*\]|[^/:]*):(\d{1,5})(?:\/|$)/i.exec(full)?.[1];
  const port = typed === undefined ? DEFAULT_PORT : Number(typed);
  if (!(port > 0 && port < 65536)) return { error: 'invalid' };
  const path = url.pathname.replace(/\/+$/, '');
  const shown = host.includes(':') ? `[${host}]` : host;
  return {
    base: `${url.protocol}//${shown}:${port}${path}`,
    protocol: url.protocol,
    host,
    port,
    path,
  };
}

/** A SHA-256 certificate fingerprint (64 hex digits, colons or spaces allowed) -> upper-case hex. */
export function parseFingerprint(value) {
  const raw = text(value);
  if (!raw) return { fingerprint: null };
  const hex = raw.replace(/^.*=/, '').replace(/[\s:]/g, '').toUpperCase();
  return /^[0-9A-F]{64}$/.test(hex) ? { fingerprint: hex } : { error: 'invalid' };
}

export function normalizeConfig(raw = {}) {
  raw = raw ?? {};
  const address = parseAddress(raw.url);
  const pin = parseFingerprint(raw.fingerprint);
  const username = text(raw.username);
  // A password is sent as typed (spaces included), never trimmed.
  const password = typeof raw.password === 'string' ? raw.password : '';
  let error = address.error ? `address_${address.error}` : null;
  if (!error && !username && password) error = 'username_missing';
  if (!error && username && !password) error = 'password_missing';
  if (
    !error &&
    // A colon cannot be carried by the name in HTTP basic authentication.
    (/[:]/.test(username) ||
      CONTROL.test(username) ||
      CONTROL.test(password) ||
      username.length > 200 ||
      password.length > 500)
  ) {
    error = 'credentials_invalid';
  }
  if (!error && pin.error) error = 'fingerprint_invalid';
  if (!error && pin.fingerprint && address.protocol !== 'https:') error = 'fingerprint_http';
  const poll = Number(raw.poll_interval);
  const seconds =
    Number.isInteger(poll) && poll >= POLL_INTERVAL.min && poll <= POLL_INTERVAL.max
      ? poll
      : POLL_INTERVAL.default;
  return {
    error,
    address: address.error ? null : address,
    username,
    password,
    fingerprint: pin.fingerprint ?? null,
    /** May the settings of a path without video be read (src/app.js, `fetchDemand`)? */
    detectOnDemand: raw.detect_on_demand !== false && raw.detect_on_demand !== 'false',
    pollMs: seconds * 1000,
  };
}

/** Same server read with the same account: the reads in progress go on. */
export const sameAccess = (a, b) =>
  Boolean(a && b) &&
  a.error === b.error &&
  a.address?.base === b.address?.base &&
  a.username === b.username &&
  a.password === b.password &&
  a.fingerprint === b.fingerprint;
