// -----------------------------------------------------------------------------
// The HTTP transport: TLS checked before anything is sent, deadlines, caps.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import tls from 'node:tls';
import { normalizeConfig } from '../src/config.js';
import { httpGet } from '../src/http.js';
import { PASSWORD, USER, fakeMediamtx, path } from './helpers/fakeMediamtx.js';
import { setup, within } from './helpers/setup.js';
import { selfSigned } from './kit/certs.mjs';

const account = { username: USER, password: PASSWORD };
const get = (url, options = {}) => {
  const c = normalizeConfig({ url, ...account, ...options.config });
  assert.equal(c.error, null);
  return within(
    httpGet(c.address, { ...account, fingerprint: c.fingerprint, path: '/v3/info', ...options }),
  );
};
const listen = async (t, server) => {
  const sockets = new Set();
  server.on('connection', (s) => {
    sockets.add(s);
    s.on('error', () => {});
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  t.after(() => {
    for (const s of sockets) s.destroy();
    server.close();
  });
  return server.address().port;
};

test('a self-signed certificate: refused, then accepted with its fingerprint', async (t) => {
  const cert = selfSigned('mediamtx');
  const ctx = await setup(t, {
    server: { tls: cert, paths: [path('door')] },
    config: { fingerprint: cert.fingerprint256 },
  });
  assert.equal(ctx.status().connected, true);
  const without = await setup(t, { reuse: ctx.mtx });
  assert.match(without.status().message.en, /certificate refused/);
  const requests = ctx.mtx.requests.length;
  const other = await setup(t, { reuse: ctx.mtx, config: { fingerprint: 'AB'.repeat(32) } });
  assert.match(other.status().message.en, /not the one of the fingerprint/);
  assert.equal(ctx.mtx.requests.length, requests, 'no request reached it');
});

test('an impostor gets not one byte of the request', async (t) => {
  let received = 0;
  const impostor = tls.createServer(selfSigned('impostor'), (socket) => {
    socket.on('data', (d) => (received += d.length));
    socket.on('error', () => {});
    socket.write('HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\n{}');
  });
  const port = await listen(t, impostor);
  for (const config of [{}, { fingerprint: 'AB'.repeat(32) }]) {
    await assert.rejects(get(`https://127.0.0.1:${port}`, { config }), /certificate/);
  }
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(received, 0);
});

test('a path before the API (reverse proxy), the basic authentication, no cookie', async (t) => {
  const mtx = await fakeMediamtx();
  t.after(() => mtx.close());
  await get(`${mtx.url}/mtx`);
  const [request] = mtx.requests;
  assert.equal(request.url, '/mtx/v3/info');
  assert.equal(request.headers.host, `127.0.0.1:${mtx.port}`);
  const [scheme, value] = request.headers.authorization.split(' ');
  assert.equal(scheme, 'Basic');
  assert.equal(Buffer.from(value, 'base64').toString(), `${USER}:${PASSWORD}`);
});

test('silence, a trickle, a closed port, something else than HTTP', async (t) => {
  const silent = await listen(t, net.createServer());
  const url = `http://127.0.0.1:${silent}`;
  await assert.rejects(get(url, { timeout: 100 }), { kind: 'timeout' });
  await assert.rejects(get(url, { timeout: 5000, idleTimeout: 50 }), { kind: 'timeout' });
  // These two answer once the request is there, as a server does.
  const trickle = net.createServer((s) => {
    let timer;
    s.once('data', () => {
      s.write('HTTP/1.1 200 OK\r\nContent-Length: 1000\r\n\r\n');
      timer = setInterval(() => s.write(' '), 10);
    });
    s.on('close', () => clearInterval(timer));
  });
  const slow = await listen(t, trickle);
  await assert.rejects(get(`http://127.0.0.1:${slow}`, { timeout: 200, idleTimeout: 100 }), {
    kind: 'timeout',
  });
  const ends = (text) => net.createServer((s) => s.once('data', () => s.end(text)));
  const ssh = await listen(t, ends('SSH-2.0-test\r\n'));
  await assert.rejects(get(`http://127.0.0.1:${ssh}`), { kind: 'format' });
  // The RTSP port of MediaMTX passes for HTTP: its 400 is said with a hint.
  const rtsp = await listen(t, ends('RTSP/1.0 400 Bad Request\r\n\r\n'));
  const ctx = await setup(t, { config: { url: `http://127.0.0.1:${rtsp}` } });
  assert.match(ctx.status().message.en, /another port, or https/);
  const closed = net.createServer();
  const port = await listen(t, closed);
  await new Promise((r) => closed.close(r));
  await assert.rejects(get(`http://127.0.0.1:${port}`), /connection refused/);
});

test('an abort stops the request at once', async (t) => {
  const port = await listen(t, net.createServer());
  const controller = new AbortController();
  const run = get(`http://127.0.0.1:${port}`, { signal: controller.signal });
  setTimeout(() => controller.abort(), 20);
  await assert.rejects(run, { kind: 'aborted' });
  await assert.rejects(get(`http://127.0.0.1:${port}`, { signal: controller.signal }), {
    kind: 'aborted',
  });
});
