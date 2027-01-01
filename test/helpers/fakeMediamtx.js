// -----------------------------------------------------------------------------
// A simulated MediaMTX on 127.0.0.1, after the answers of a real MediaMTX
// 1.23.0 (test/fixtures): the list of the paths (paged), the settings of one
// path (with the address and password of a camera, as a 1.9.3 gives them), the
// version, basic authentication. `srv.paths` is changed live by the tests.
// -----------------------------------------------------------------------------

import http from 'node:http';
import https from 'node:https';

/** The route of the settings, without the name: key of `override`. */
export const SETTINGS = '/v3/config/paths/get';
export const USER = 'gladys';
/** Built at run time: no secret-looking text in the repository. */
export const PASSWORD = ['test', 'password', 'not', 'real'].join('-');
export const CAMERA_PASSWORD = ['camera', 'secret'].join('-');
const ZERO = '0001-01-01T00:00:00Z';

/** A path as MediaMTX lists it. `state`: live | dead (static source) | empty | always (offline picture). */
export const path = (name, state = 'live', extra = {}) => {
  const live = state === 'live';
  const available = live || state === 'always';
  const time = '2027-01-01T10:00:00.5Z';
  return {
    name,
    confName: name,
    available,
    availableTime: available ? time : null,
    online: live || state === 'dead',
    onlineTime: live ? time : state === 'dead' ? ZERO : null,
    recording: false,
    source: state === 'empty' || state === 'always' ? null : { type: 'rtspSource', id: '' },
    tracks2: [],
    readerCount: 0,
    inboundBytes: 0,
    outboundBytes: 0,
    inboundFramesInError: 0,
    forwardDestCount: 0,
    ready: available,
    readyTime: available ? time : null,
    bytesReceived: 0,
    bytesSent: 0,
    readers: [],
    ...extra,
  };
};

export async function fakeMediamtx({ paths = [], tls } = {}) {
  const srv = {
    paths: new Map(paths.map((p) => [p.name, p])),
    /** Names of the settings that are on demand: 'source' or 'run'. */
    onDemand: new Map(),
    /** Settings that stay without a path of theirs (an expression, `all_others`). */
    kept: new Set(),
    version: 'v1.23.0',
    auth: { user: USER, pass: PASSWORD },
    /** route -> (req, res) => void, in place of the normal answer. */
    override: {},
    requests: [],
    set: (name, state, extra) => srv.paths.set(name, path(name, state, extra)),
    /** Counters of a live path moved on. */
    traffic(name, { bytesIn = 0, bytesOut = 0, readers } = {}) {
      const p = srv.paths.get(name);
      p.inboundBytes += bytesIn;
      p.outboundBytes += bytesOut;
      if (readers !== undefined) p.readerCount = readers;
    },
    /** Names of the settings asked so far. */
    asked: () => srv.requests.filter((r) => r.route === SETTINGS).map((r) => r.name),
    count: (route) => srv.requests.filter((r) => r.route === route).length,
  };
  const settings = (name) => {
    const known =
      srv.kept.has(name) ||
      srv.onDemand.has(name) ||
      [...srv.paths.values()].some((p) => p.confName === name);
    return known
      ? {
          name,
          source: `rtsp://admin:${CAMERA_PASSWORD}@192.0.2.10:554/h264`,
          sourceOnDemand: srv.onDemand.get(name) === 'source',
          runOnDemand: srv.onDemand.get(name) === 'run' ? 'ffmpeg -i cam' : '',
          publishPass: CAMERA_PASSWORD,
        }
      : null;
  };
  const send = (res, status, json) => {
    const body = JSON.stringify(json);
    res.writeHead(status, {
      'Content-Type': 'application/json; charset=utf-8',
      Server: 'mediamtx',
    });
    res.end(body);
  };
  const handler = (req, res) => {
    const url = new URL(req.url, 'http://x');
    const one = url.pathname.startsWith(`${SETTINGS}/`);
    const route = one ? SETTINGS : url.pathname;
    const name = one ? decodeURIComponent(url.pathname.slice(SETTINGS.length + 1)) : undefined;
    srv.requests.push({ route, name, method: req.method, url: req.url, headers: req.headers });
    if (srv.override[route]) {
      srv.override[route](req, res);
      return;
    }
    if (srv.auth) {
      const expected = Buffer.from(`${srv.auth.user}:${srv.auth.pass}`).toString('base64');
      if (req.headers.authorization !== `Basic ${expected}`) {
        send(res, 401, { status: 'error', error: 'authentication error' });
        return;
      }
    }
    const size = Number(url.searchParams.get('itemsPerPage') ?? 100);
    const page = Number(url.searchParams.get('page') ?? 0);
    const list = (all) =>
      send(res, 200, {
        itemCount: all.length,
        pageCount: Math.ceil(all.length / size),
        items: all.slice(page * size, (page + 1) * size),
      });
    if (route === '/v3/info') send(res, 200, { version: srv.version, started: ZERO });
    else if (route === '/v3/paths/list') list([...srv.paths.values()]);
    else if (one && settings(name)) send(res, 200, settings(name));
    else if (one) send(res, 404, { status: 'error', error: 'path configuration not found' });
    else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('404 page not found');
    }
  };
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  srv.port = server.address().port;
  srv.url = `${tls ? 'https' : 'http'}://127.0.0.1:${srv.port}`;
  srv.close = () =>
    new Promise((resolve) => {
      server.close(resolve);
      server.closeAllConnections();
    });
  return srv;
}
