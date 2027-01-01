// -----------------------------------------------------------------------------
// The only network access of the integration: one GET to the Control API of
// MediaMTX, on its own connection. A deadline for the whole exchange, a size
// cap on the body, no redirection followed, abortable.
//
// https: the certificate must be valid for the host; or, when the user typed
// its SHA-256 fingerprint (the self-signed certificate of `apiEncryption`),
// be exactly that one. Either way it is checked before the first byte of the
// request: the password never reaches another server.
// -----------------------------------------------------------------------------

import http from 'node:http';
import net from 'node:net';
import tls from 'node:tls';
import { LIMITS, TIMINGS } from './constants.js';

export class MediamtxError extends Error {
  /**
   * @param {'network'|'timeout'|'tls'|'pin'|'size'|'format'|'redirect'|'http'|'aborted'} kind
   * @param {string} message fixed words only: never a password, an address of a
   *   camera nor a text sent by the server
   * @param {{ status?: number, retryAfter?: number, missing?: boolean }} details `missing`: MediaMTX
   *   itself says that it has no settings of this name
   */
  constructor(kind, message, { status, retryAfter, missing = false } = {}) {
    super(message);
    this.name = 'MediamtxError';
    this.kind = kind;
    this.status = status;
    this.retryAfter = retryAfter;
    this.missing = missing;
  }
}

const NETWORK = {
  ECONNREFUSED: 'connection refused',
  ECONNRESET: 'connection reset',
  EHOSTUNREACH: 'host unreachable',
  ENETUNREACH: 'network unreachable',
  ENOTFOUND: 'unknown host name',
  EAI_AGAIN: 'host name not resolved',
  ETIMEDOUT: 'connection timed out',
  EPIPE: 'connection closed',
};

const TLS_CODES = /CERT|SELF_SIGNED|UNABLE_TO|ALTNAME|ERR_SSL|EPROTO/;

const networkError = (err) => {
  if (err instanceof MediamtxError) return err;
  const code = String(err?.code ?? '');
  if (TLS_CODES.test(code)) return new MediamtxError('tls', 'certificate refused');
  if (code.startsWith('HPE_')) return new MediamtxError('format', 'not HTTP');
  return new MediamtxError('network', NETWORK[code] ?? 'network error');
};

/** Retry-After (seconds, or an HTTP date compared with the server's Date) -> ms, or undefined. */
export function retryAfterOf(value, serverDate) {
  const trimmed = String(value ?? '').trim();
  if (/^\d{1,9}$/.test(trimmed)) return Number(trimmed) * 1000;
  const date = Date.parse(trimmed);
  const now = Date.parse(String(serverDate ?? ''));
  return Number.isFinite(date) && Number.isFinite(now) ? Math.max(0, date - now) : undefined;
}

/** A connected socket, its certificate checked; nothing written on it yet. */
function connect({ protocol, host, port }, fingerprint, timeout, signal) {
  return new Promise((resolve, reject) => {
    const secure = protocol === 'https:';
    const socket = secure
      ? tls.connect({
          host,
          port,
          servername: net.isIP(host) ? undefined : host,
          rejectUnauthorized: !fingerprint,
        })
      : net.connect({ host, port });
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (err) {
        socket.destroy();
        reject(err);
      } else {
        resolve(socket);
      }
    };
    const onAbort = () => finish(new MediamtxError('aborted', 'aborted'));
    const timer = setTimeout(
      () => finish(new MediamtxError('timeout', 'no connection within the delay')),
      timeout,
    );
    signal?.addEventListener('abort', onAbort, { once: true });
    socket.once(secure ? 'secureConnect' : 'connect', () => {
      if (fingerprint) {
        const seen = socket.getPeerCertificate()?.fingerprint256?.replaceAll(':', '');
        if (seen !== fingerprint) {
          finish(new MediamtxError('pin', 'another certificate than the fingerprint typed'));
          return;
        }
      }
      finish();
    });
    socket.on('error', (err) => finish(networkError(err)));
  });
}

/**
 * GET `path` (with its query) under the address; resolves { status, headers,
 * body } for any status, rejects a MediamtxError for a transport failure.
 * @param {{ protocol: string, host: string, port: number, path: string }} address
 * @param {{ path: string, username?: string, password?: string, fingerprint?: string | null,
 *   timeout?: number, idleTimeout?: number, maxBytes?: number, signal?: AbortSignal }} options
 */
export async function httpGet(
  address,
  {
    path,
    username = '',
    password = '',
    fingerprint = null,
    timeout = TIMINGS.readTimeout,
    idleTimeout = TIMINGS.idleTimeout,
    maxBytes = LIMITS.ANSWER_BYTES,
    signal,
  },
) {
  if (signal?.aborted) throw new MediamtxError('aborted', 'aborted');
  const started = performance.now();
  const socket = await connect(
    address,
    fingerprint,
    Math.min(timeout, TIMINGS.connectTimeout),
    signal,
  );
  const left = Math.max(1, timeout - (performance.now() - started));
  return new Promise((resolve, reject) => {
    let settled = false;
    let idle;
    let req;
    const settle = (err, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      clearTimeout(idle);
      signal?.removeEventListener('abort', onAbort);
      req?.destroy();
      socket.destroy();
      if (err) reject(err);
      else resolve(value);
    };
    const onAbort = () => settle(new MediamtxError('aborted', 'aborted'));
    const timer = setTimeout(
      () => settle(new MediamtxError('timeout', 'no answer within the delay')),
      left,
    );
    const armIdle = () => {
      clearTimeout(idle);
      idle = setTimeout(
        () => settle(new MediamtxError('timeout', 'no answer within the delay')),
        idleTimeout,
      );
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    const shown = address.host.includes(':') ? `[${address.host}]` : address.host;
    const headers = {
      Accept: 'application/json',
      Connection: 'close',
      Host: `${shown}:${address.port}`,
    };
    if (username) {
      headers.Authorization = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`;
    }
    req = http.request({
      method: 'GET',
      path: `${address.path}${path}`,
      headers,
      // The connection checked above is the one used.
      createConnection: () => socket,
    });
    req.on('response', (res) => {
      armIdle();
      const tooLarge = () => settle(new MediamtxError('size', 'answer too large'));
      if (Number(res.headers['content-length']) > maxBytes) {
        tooLarge();
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > maxBytes) {
          tooLarge();
          return;
        }
        chunks.push(chunk);
        armIdle();
      });
      res.on('end', () =>
        settle(undefined, {
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
      res.on('error', (err) => settle(networkError(err)));
    });
    req.on('error', (err) => settle(networkError(err)));
    armIdle();
    req.end();
  });
}
