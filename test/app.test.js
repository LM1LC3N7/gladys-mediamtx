// -----------------------------------------------------------------------------
// Reads, states, badges, outages, refusals: the app on the simulated MediaMTX.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig } from '../src/config.js';
import { LIMITS, TIMINGS } from '../src/constants.js';
import { buildStreamDevice } from '../src/devices.js';
import { credentialsMarks, memoryStore } from '../src/store.js';
import { CAMERA_PASSWORD, PASSWORD, SETTINGS, path } from './helpers/fakeMediamtx.js';
import { setup, until, within } from './helpers/setup.js';

const house = () => [
  path('door', 'live', { readerCount: 2 }),
  path('garden', 'dead'),
  path('gate', 'always'),
  path('attic', 'empty'),
];

test('a first read: live or not, viewers, badges, status, Discovery', async (t) => {
  const ctx = await setup(t, { server: { paths: house() } });
  assert.equal(ctx.state('door', 'live'), 1);
  assert.equal(ctx.state('door', 'readers'), 2);
  // `online: true` for a camera never reached, `available: true` for the offline picture.
  for (const name of ['garden', 'gate', 'attic']) {
    assert.equal(ctx.state(name, 'live'), 0, name);
    assert.equal(ctx.state(name, 'rate_in'), 0, name);
    assert.equal(ctx.badge(name).degraded, true, name);
  }
  assert.equal(ctx.state('door', 'rate_in'), undefined, 'no rate from one read');
  assert.deepEqual([ctx.badge('door').transport, ctx.badge('door').degraded], ['local', undefined]);
  assert.equal(ctx.serverState('streams_live'), 1);
  assert.equal(ctx.serverState('streams_offline'), 3);
  assert.equal(ctx.serverState('readers'), 2);
  assert.equal(ctx.serverState('rate_in'), undefined, 'a sum with an unknown part is unknown');
  assert.equal(ctx.status().connected, true);
  assert.match(ctx.status().message.en, /MediaMTX v1\.23\.0 connected: 1 live out of 4 streams/);
  assert.deepEqual(
    ctx.gladys.fake.discoveredDevices.map((d) => d.name),
    ['MediaMTX', 'attic', 'door', 'garden', 'gate'],
  );
  assert.deepEqual(ctx.events(), []);
});

test('only GET requests, on three routes', async (t) => {
  const ctx = await setup(t, { server: { paths: house() } });
  ctx.mtx.set('door', 'dead');
  await ctx.next();
  await ctx.next();
  assert.ok(ctx.mtx.requests.every((r) => r.method === 'GET'));
  assert.deepEqual([...new Set(ctx.mtx.requests.map((r) => r.route))].sort(), [
    SETTINGS,
    '/v3/info',
    '/v3/paths/list',
  ]);
});

test('the rates: bits between two reads over the time really elapsed', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  ctx.mtx.traffic('door', { bytesIn: 3_750_000, bytesOut: 7_500_000, readers: 1 });
  await ctx.next();
  assert.equal(ctx.state('door', 'rate_in'), 1000);
  assert.equal(ctx.state('door', 'rate_out'), 2000);
  assert.equal(ctx.serverState('rate_in'), 1000);
  // The stream restarted (new counters): not a rate, the last one stays until the next read.
  const sent = ctx.gladys.fake.states.length;
  ctx.mtx.set('door', 'live', { availableTime: '2027-01-01T11:00:00Z', inboundBytes: 9_000_000 });
  await ctx.next();
  assert.ok(
    !ctx.gladys.fake.states
      .slice(sent)
      .some((s) => s.device_feature_external_id.endsWith('door:rate_in')),
  );
  ctx.mtx.traffic('door', { bytesIn: 375_000 });
  await ctx.next();
  assert.equal(ctx.state('door', 'rate_in'), 100);
});

test('the rate is not averaged over an outage', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  ctx.mtx.override['/v3/paths/list'] = (_req, res) => res.destroy();
  await ctx.next();
  await ctx.next();
  await ctx.next(60_000);
  delete ctx.mtx.override['/v3/paths/list'];
  ctx.mtx.traffic('door', { bytesIn: 50_000_000 });
  await ctx.next(120_000);
  assert.equal(ctx.status().connected, true);
  assert.equal(ctx.state('door', 'rate_in'), undefined);
});

test('a stream cut: value and badge at once; the picture played by MediaMTX is not a rate', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  ctx.mtx.set('door', 'always', { inboundBytes: 9_000_000 });
  await ctx.next();
  assert.equal(ctx.state('door', 'live'), 0);
  assert.equal(ctx.state('door', 'rate_in'), 0);
  assert.match(ctx.badge('door').message.en, /No video/);
  // Back: the bytes of the picture are not the ones of the camera.
  ctx.mtx.set('door', 'live', { inboundBytes: 99_000_000 });
  await ctx.next();
  assert.equal(ctx.state('door', 'live'), 1);
  assert.equal(ctx.state('door', 'rate_in'), 0);
});

test('on demand: standby, neither offline nor degraded; its settings never leave', async (t) => {
  for (const kind of ['source', 'run']) {
    const ctx = await setup(t, { server: { paths: [path('cam', 'dead')] }, connect: false });
    ctx.mtx.onDemand.set('cam', kind);
    await ctx.gladys.connect();
    await ctx.settled();
    assert.equal(ctx.state('cam', 'live'), 0);
    assert.equal(ctx.badge('cam').degraded, undefined, kind);
    assert.equal(ctx.serverState('streams_offline'), 0);
    const widget = await ctx.gladys.fake.widgetGet('streams');
    assert.match(JSON.stringify(widget.data), /On standby/);
  }
});

test('MediaMTX out of reach: unreachable badges, no state published, the widget says so', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  const states = ctx.gladys.fake.states.length;
  ctx.mtx.override['/v3/paths/list'] = (_req, res) => res.destroy();
  await ctx.next();
  assert.equal(ctx.status().connected, false);
  assert.match(ctx.status().message.en, /cannot be read: connection reset/);
  assert.equal(ctx.badge('door').transport, 'unreachable');
  assert.match(ctx.badge('door').message.fr, /pas les actuelles/);
  assert.equal(ctx.gladys.fake.states.length, states);
  const widget = JSON.stringify((await ctx.gladys.fake.widgetGet('streams')).data);
  assert.match(widget, /cannot be read/);
  assert.doesNotMatch(widget, /door/);
  // The text of the outage does not change while it lasts.
  const statuses = ctx.gladys.fake.connectionStatuses.length;
  await ctx.next();
  await ctx.next(60_000);
  assert.equal(ctx.gladys.fake.connectionStatuses.length, statuses);
  delete ctx.mtx.override['/v3/paths/list'];
  await ctx.next(120_000);
  assert.equal(ctx.status().connected, true);
  assert.equal(ctx.badge('door').transport, 'local');
});

test('failed reads are spaced further and further, then the interval comes back', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  ctx.mtx.override['/v3/paths/list'] = (_req, res) => {
    res.writeHead(500);
    res.end();
  };
  await ctx.next();
  for (const wait of [30_000, 60_000, 120_000, 240_000, 300_000, 300_000]) {
    const before = ctx.reads();
    await ctx.clock.advance(wait - 1000);
    assert.equal(ctx.reads(), before, `not before ${wait}`);
    await ctx.next(1000);
    assert.equal(ctx.reads(), before + 1);
  }
  delete ctx.mtx.override['/v3/paths/list'];
  await ctx.next(300_000);
  await ctx.next(30_000);
  assert.equal(ctx.status().connected, true);
});

test('another server at this address is told as such', async (t) => {
  for (const [answer, text] of [
    [[200, '<html>'], /not an answer of MediaMTX/],
    [[200, '{"items":3}'], /not an answer of MediaMTX/],
    [[404, ''], /not the Control API/],
    [[302, '', { Location: 'http://127.0.0.1:1/' }], /redirection/],
  ]) {
    const ctx = await setup(t, { server: { paths: [path('door')] }, connect: false });
    ctx.mtx.override['/v3/paths/list'] = (_req, res) => {
      res.writeHead(answer[0], answer[2]);
      res.end(answer[1]);
    };
    await ctx.gladys.connect();
    await ctx.settled();
    assert.match(ctx.status().message.en, text);
    assert.equal(ctx.reads(), 1);
  }
});

test('an answer too large is cut before its end', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] }, connect: false });
  let written = 0;
  ctx.mtx.override['/v3/paths/list'] = (_req, res) => {
    const chunk = Buffer.alloc(256 * 1024, 0x20);
    const more = () => {
      while (written < 400 * chunk.length && !res.destroyed) {
        written += chunk.length;
        if (!res.write(chunk)) {
          res.once('drain', more);
          return;
        }
      }
    };
    more();
  };
  await ctx.gladys.connect();
  await ctx.settled();
  assert.match(ctx.status().message.en, /answer too large/);
  assert.ok(written < 40 * 1024 * 1024, `${written} bytes written`);
});

// --- Refusals ------------------------------------------------------------------------

test('a refused password is sent once; saving or the test button tries again', async (t) => {
  const ctx = await setup(t, {
    server: { paths: [path('door')] },
    config: { password: 'wrong' },
  });
  assert.match(ctx.status().message.en, /refused the user name or the password/);
  assert.equal(ctx.badge('door').transport, 'unreachable');
  await ctx.clock.advance(3600_000);
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, password: 'wrong', poll_interval: 60 });
  await until(ctx, () => ctx.reads() === 2 && !ctx.app.readPromise, 'the saved one tried');
  const ack = await within(ctx.gladys.fake.action('test_connection'));
  assert.equal(ack.success, false);
  assert.match(ack.error, /refused/);
  assert.equal(ctx.reads(), 3, 'one try per click');
  await ctx.clock.advance(3600_000);
  assert.equal(ctx.reads(), 3);
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, password: PASSWORD });
  await until(ctx, () => ctx.status().connected, 'connected with the right one');
});

test('a refusal outlives a restart; another password is tried, even with the same marks', async (t) => {
  const store = memoryStore();
  const first = await setup(t, {
    server: { paths: [path('door')] },
    config: { password: 'wrong' },
    store,
  });
  first.app.shutdown();
  assert.ok(store.data.refused);
  assert.doesNotMatch(JSON.stringify(store.data), /wrong/);
  const again = await setup(t, { reuse: first.mtx, config: { password: 'wrong' }, store });
  assert.equal(first.reads(), 1, 'not sent again after the restart');
  assert.match(again.status().message.en, /refused/);
  again.app.shutdown();
  const fixed = await setup(t, { reuse: first.mtx, store });
  await until(fixed, () => fixed.status().connected, 'connected');
  assert.equal(store.data.refused, null);
  fixed.app.shutdown();
  // In the same process, a changed password is tried whatever the marks say.
  const other = await setup(t, { reuse: first.mtx, config: { password: 'wrong' } });
  const config = { ...other.raw, password: PASSWORD };
  other.app.memory.refused.marks = credentialsMarks(
    other.app.memory.refused.salt,
    normalizeConfig(config),
  );
  await other.app.connectedWith(async () => config);
  await until(other, () => other.status().connected, 'connected', { step: 1000 });
});

test('no user typed and one is needed: said, and tried again alone', async (t) => {
  const ctx = await setup(t, {
    server: { paths: [path('door')] },
    config: { username: '', password: '' },
  });
  assert.match(ctx.status().message.en, /asks for a user/);
  assert.equal(ctx.mtx.requests[0].headers.authorization, undefined);
  ctx.mtx.auth = null; // mediamtx.yml changed
  await ctx.next();
  assert.equal(ctx.status().connected, true);
});

/** The server answers `status` on this route. */
const answers = (ctx, route, status, headers = {}, body = '') => {
  ctx.mtx.override[route] = (_req, res) => {
    res.writeHead(status, headers);
    res.end(body);
  };
};

// --- Settings of the paths -----------------------------------------------------------

test('the settings: none read while there is video; one path, once each time it stops', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door'), path('yard'), path('gate')] } });
  for (let i = 0; i < 45; i += 1) await ctx.next();
  assert.deepEqual(ctx.mtx.asked(), []);
  ctx.mtx.set('gate', 'always'); // the offline picture: cannot be on demand
  ctx.mtx.set('yard', 'dead');
  for (let i = 0; i < 45; i += 1) await ctx.next();
  assert.deepEqual(ctx.mtx.asked(), ['yard']);
  assert.equal(ctx.serverState('streams_offline'), 2);
  ctx.mtx.set('yard', 'live');
  await ctx.next();
  ctx.mtx.set('yard', 'dead');
  await ctx.next();
  await ctx.next();
  assert.deepEqual(ctx.mtx.asked(), ['yard', 'yard']);
  assert.ok(ctx.mtx.requests.every((r) => !r.url.includes('/config/paths/list')));
});

test('the settings: only of the streams added, of all when the server is added', async (t) => {
  for (const withServer of [false, true]) {
    const ctx = await setup(t, { server: { paths: house() }, created: ['garden'], withServer });
    assert.deepEqual(ctx.mtx.asked(), withServer ? ['garden', 'attic'] : ['garden']);
  }
});

test('the settings: 20 a read at most, the streams added first; meanwhile not known', async (t) => {
  const paths = Array.from({ length: 50 }, (_, i) => path(`c${i}`, 'dead'));
  const ctx = await setup(t, { server: { paths }, created: ['c49'] });
  assert.equal(ctx.mtx.asked().length, 20);
  assert.equal(ctx.mtx.asked()[0], 'c49');
  assert.equal(ctx.serverState('streams_offline'), undefined, 'not a number without the rest');
  const server = () =>
    ctx.gladys.fake.transports.filter((b) => b.device_external_id.endsWith('server:main')).at(-1);
  assert.match(server().message.en, /not up to date/);
  await ctx.next();
  assert.equal(ctx.mtx.asked().length, 40);
  await ctx.next();
  await ctx.next();
  assert.equal(new Set(ctx.mtx.asked()).size, 50);
  assert.equal(ctx.mtx.asked().length, 50);
  assert.equal(ctx.serverState('streams_offline'), 50);
  assert.equal(server().degraded, undefined);
});

test('settings refused (401, 403, 404): never said "cut", and it is said; asked again after 1 h', async (t) => {
  for (const status of [401, 403, 404]) {
    const ctx = await setup(t, {
      server: { paths: [path('door'), path('cam'), path('gate')] },
      connect: false,
    });
    ctx.mtx.onDemand.set('cam', 'source');
    answers(ctx, SETTINGS, status);
    answers(ctx, '/v3/info', status);
    await ctx.gladys.connect();
    await ctx.settled();
    for (const name of ['door', 'cam']) ctx.mtx.set(name, 'dead');
    ctx.mtx.set('gate', 'always');
    for (let i = 0; i < 100; i += 1) await ctx.next();
    assert.equal(ctx.status().connected, true);
    assert.equal(ctx.store.data.refused, null);
    // Only the offline picture proves a cut by itself.
    assert.deepEqual(ctx.events(), [['stream_offline', 'gate', 'no_video']]);
    assert.equal(ctx.state('door', 'live'), 0);
    assert.equal(ctx.serverState('streams_offline'), 0, 'the last one known');
    for (const name of ['door', 'cam']) {
      assert.match(ctx.badge(name).message.en, /on standby or cut, Gladys cannot tell/);
    }
    assert.match(
      ctx.status().message.en,
      new RegExp(`refuses .*HTTP ${status}.*"on standby or cut"`),
    );
    assert.match(ctx.status().message.fr, /ne lance pas la scène « coupé »/);
    assert.equal(ctx.mtx.asked().length, 1, 'not asked at each read');
    // Allowed by now: the test button asks again, the real cut is told.
    delete ctx.mtx.override[SETTINGS];
    await within(ctx.gladys.fake.action('test_connection'));
    await ctx.next();
    await ctx.next();
    assert.deepEqual(ctx.events().slice(1), [['stream_offline', 'door', 'no_video']]);
    assert.equal(ctx.serverState('streams_offline'), 2);
    assert.doesNotMatch(ctx.status().message.en, /refuses/);
  }
});

test('settings refused: asked again after 1 h on its own', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door', 'dead')] }, connect: false });
  answers(ctx, SETTINGS, 403);
  await ctx.gladys.connect();
  await ctx.settled();
  delete ctx.mtx.override[SETTINGS];
  for (let i = 0; i < 119; i += 1) await ctx.next();
  assert.equal(ctx.mtx.asked().length, 1);
  await ctx.next();
  await ctx.next();
  assert.equal(ctx.mtx.asked().length, 2);
  assert.equal(ctx.serverState('streams_offline'), 1);
});

test('settings in error (500): next read, the others go on; not understood: after 1 h', async (t) => {
  for (const [status, body, asked] of [
    [500, '', ['a', 'b', 'a', 'a']],
    [200, '{}', ['a', 'b']],
    [200, '<html>', ['a', 'b']],
    [400, '', ['a', 'b']],
  ]) {
    const ctx = await setup(t, {
      server: { paths: [path('a', 'dead'), path('b', 'dead')] },
      connect: false,
    });
    ctx.mtx.override[SETTINGS] = (req, res) => {
      const mine = req.url.endsWith('/a');
      res.writeHead(mine ? status : 200);
      res.end(mine ? body : JSON.stringify({ name: 'b', sourceOnDemand: false }));
    };
    await ctx.gladys.connect();
    await ctx.settled();
    await ctx.next();
    await ctx.next();
    assert.deepEqual(ctx.mtx.asked(), asked, `${status} ${body}`);
    assert.match(ctx.badge('a').message.en, /on standby or cut/);
    assert.match(ctx.badge('b').message.en, /gives nothing/);
  }
});

test('the option turned off: no settings read, no cut told, and it is said', async (t) => {
  const ctx = await setup(t, {
    server: { paths: [path('door'), path('garden', 'dead')] },
    config: { detect_on_demand: false },
  });
  ctx.mtx.set('door', 'dead');
  for (let i = 0; i < 5; i += 1) await ctx.next();
  assert.deepEqual(ctx.mtx.asked(), []);
  assert.deepEqual(ctx.events(), []);
  assert.equal(ctx.state('door', 'live'), 0);
  assert.equal(ctx.serverState('streams_offline'), undefined);
  assert.match(ctx.status().message.en, /option off.*"on standby or cut" and does not start/);
  assert.match(ctx.badge('door').message.en, /Gladys cannot tell/);
  // Turned on: asked at the next read, the cut is told.
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, detect_on_demand: true });
  assert.doesNotMatch(ctx.status().message.en, /option off/);
  assert.equal(ctx.reads(), 6, 'no read for that');
  await ctx.next();
  await ctx.next();
  assert.deepEqual(ctx.events(), [['stream_offline', 'door', 'no_video']]);
  assert.match(ctx.badge('door').message.en, /gives nothing/);
  // Turned off again: nothing of what was read is used any more, at once.
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, detect_on_demand: false });
  assert.match(ctx.badge('door').message.en, /Gladys cannot tell/);
  assert.match(ctx.status().message.en, /option off/);
});

test('the option turned off during a read: the other settings are not asked', async (t) => {
  const ctx = await setup(t, { server: { paths: house() }, connect: false });
  const held = [];
  ctx.mtx.override[SETTINGS] = (_req, res) => held.push(res);
  await ctx.gladys.connect();
  await until(ctx, () => held.length === 1, 'the first settings asked');
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, detect_on_demand: false });
  held[0].end(JSON.stringify({ name: ctx.mtx.asked()[0], sourceOnDemand: false }));
  await ctx.settled();
  assert.equal(ctx.mtx.asked().length, 1);
  assert.equal(ctx.app.demand.size, 0);
});

test('a pause asked with the settings (429): the values are published, then every read waits', async (t) => {
  const ctx = await setup(t, { server: { paths: house() }, connect: false });
  answers(ctx, SETTINGS, 429, { 'Retry-After': '300' });
  await ctx.gladys.connect();
  await ctx.settled();
  assert.equal(ctx.state('door', 'live'), 1);
  assert.match(ctx.status().message.en, /asked to wait/);
  assert.equal(ctx.mtx.requests.length, 2, 'nothing after the 429');
  await ctx.clock.advance(299_000);
  assert.equal(ctx.reads(), 1);
  // Without a delay given: 1 min.
  answers(ctx, SETTINGS, 429);
  await ctx.next(1_000);
  assert.equal(ctx.reads(), 2);
  assert.match(ctx.status().message.en, /asked to wait/);
  await ctx.clock.advance(59_000);
  assert.equal(ctx.reads(), 2);
  await ctx.next(1_000);
  assert.equal(ctx.reads(), 3);
});

// --- Pauses --------------------------------------------------------------------------

test('a pause: 1 min at least, 6 h at most, the same neutral text for 429 and 503', async (t) => {
  for (const [status, header, wait] of [
    [429, '1', 60_000],
    [429, undefined, 60_000],
    [503, '90', 90_000],
    [503, '999999', 6 * 3600_000],
  ]) {
    const ctx = await setup(t, { server: { paths: [path('door')] }, connect: false });
    answers(ctx, '/v3/paths/list', status, header ? { 'Retry-After': header } : {});
    await ctx.gladys.connect();
    await ctx.settled();
    assert.match(ctx.status().message.en, /asked to wait before the next read/);
    assert.doesNotMatch(JSON.stringify(ctx.status().message), /too many|trop de/);
    await ctx.clock.advance(wait - 1000);
    assert.equal(ctx.reads(), 1, `${status} ${header}`);
    await ctx.next(1000);
    assert.equal(ctx.reads(), 2, `${status} ${header}`);
  }
});

test('the pause of a server is not the one of the next server', async (t) => {
  const store = memoryStore();
  const ctx = await setup(t, { server: { paths: [path('door')] }, store, connect: false });
  answers(ctx, '/v3/paths/list', 503, { 'Retry-After': '21600' });
  await ctx.gladys.connect();
  await ctx.settled();
  // The same address, whatever else changes: it still holds.
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, password: 'other' });
  assert.match(ctx.status().message.en, /asked to wait/);
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, url: '' });
  await ctx.gladys.fake.configUpdated(ctx.raw);
  await ctx.clock.advance(60_000);
  assert.equal(ctx.reads(), 1);
  assert.ok(!JSON.stringify(store.data).includes('127.0.0.1'), 'no address in /data');
  // Another address: read at once, also when it was changed during a restart.
  const kept = JSON.parse(JSON.stringify(store.data));
  const other = await setup(t, {
    server: { paths: [path('door')] },
    memory: kept,
    clock: ctx.clock,
  });
  assert.equal(other.status().connected, true);
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, url: other.mtx.url });
  await until(ctx, () => ctx.status().connected, 'the new server read');
});

test('an exception nobody foresaw does not stop the reads', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  const updateRates = ctx.app.updateRates;
  ctx.app.updateRates = () => {
    throw new Error('unforeseen');
  };
  await ctx.next();
  assert.equal(ctx.status().connected, false);
  assert.equal(ctx.badge('door').transport, 'unreachable');
  const reads = ctx.reads();
  await ctx.clock.advance(29_000);
  assert.equal(ctx.reads(), reads);
  ctx.app.updateRates = updateRates;
  await ctx.next(1000);
  assert.equal(ctx.status().connected, true);
});

test('a pause asked (429) holds every path and a restart', async (t) => {
  const store = memoryStore();
  const ctx = await setup(t, { server: { paths: [path('door')] }, store, connect: false });
  ctx.mtx.override['/v3/paths/list'] = (_req, res) => {
    res.writeHead(429, { 'Retry-After': '300' });
    res.end();
  };
  await ctx.gladys.connect();
  await ctx.settled();
  delete ctx.mtx.override['/v3/paths/list'];
  await ctx.clock.advance(200_000);
  const ack = await within(ctx.gladys.fake.action('test_connection'));
  assert.match(ack.error, /asked to wait/);
  assert.equal(ctx.reads(), 1);
  ctx.app.shutdown();
  const again = await setup(t, { reuse: ctx.mtx, store, clock: ctx.clock });
  assert.match(again.status().message.en, /asked to wait/);
  await ctx.clock.advance(60_000);
  assert.equal(ctx.reads(), 1);
  await again.next(41_000);
  assert.equal(again.status().connected, true);
});

// --- Never sooner than the interval --------------------------------------------------

test('no read before the interval: reconnection, Discovery, button, same configuration, restart', async (t) => {
  const store = memoryStore();
  const ctx = await setup(t, { server: { paths: house() }, store });
  assert.equal(ctx.reads(), 1);
  await ctx.app.connectedWith(async () => ctx.raw);
  await ctx.gladys.fake.scanRequest();
  await ctx.gladys.fake.configUpdated(ctx.raw);
  const ack = await within(ctx.gladys.fake.action('test_connection'));
  assert.match(ack.data.message?.en ?? ack.data.en, /at the last read/);
  await ctx.clock.advance(20_000);
  assert.equal(ctx.reads(), 1);
  ctx.app.shutdown();
  const again = await setup(t, { reuse: ctx.mtx, store, clock: ctx.clock, connect: false });
  await again.gladys.connect();
  await ctx.clock.advance(5_000);
  assert.equal(ctx.reads(), 1, 'the restart waits for the interval');
  await until(again, () => ctx.reads() === 2, 'the read', { step: 1000 });
});

test('a reconnection sends again the status, the badges and the Discovery, not the values', async (t) => {
  const ctx = await setup(t, { server: { paths: house() } });
  const before = {
    statuses: ctx.gladys.fake.connectionStatuses.length,
    badges: ctx.gladys.fake.transports.length,
    states: ctx.gladys.fake.states.length,
  };
  await ctx.app.connectedWith(async () => ctx.raw);
  assert.equal(ctx.gladys.fake.connectionStatuses.length, before.statuses + 1);
  assert.equal(ctx.gladys.fake.transports.length, before.badges + 5);
  assert.equal(ctx.gladys.fake.states.length, before.states);
  await ctx.next();
  const again = ctx.gladys.fake.states.slice(before.states);
  assert.ok(
    again.some((x) => x.device_feature_external_id.endsWith('door:live') && x.state === 1),
    'an unchanged value is sent again by the next read',
  );
});

test('getConfig fails: said, tried again, spaced, without end; then it works', async (t) => {
  // The first call is the one of the SDK itself, when it connects.
  let calls = -1;
  let fail = 6;
  const ctx = await setup(t, { server: { paths: [path('door')] }, connect: false });
  ctx.gladys.getConfig = async () => {
    calls += 1;
    if (calls > 0 && calls <= fail) throw new Error('down');
    return ctx.raw;
  };
  await ctx.gladys.connect();
  await until(ctx, () => calls === 1 && ctx.status(), 'the first try');
  assert.match(ctx.status().message.en, /could not be read from Gladys/);
  for (const [i, wait] of [5, 15, 30, 60, 60].entries()) {
    await ctx.clock.advance(wait * 1000 - 500);
    assert.equal(calls, i + 1);
    await ctx.clock.advance(600);
    await until(ctx, () => calls === i + 2, `try ${i + 2}`);
  }
  await ctx.clock.advance(61_000);
  await ctx.settled();
  assert.equal(ctx.status().connected, true);
  // Later on, a failure leaves the reads alone.
  fail = Infinity;
  await ctx.app.connectedWith(() => ctx.gladys.getConfig());
  assert.equal(ctx.status().connected, true);
  await ctx.next();
  assert.equal(ctx.state('door', 'live'), 1);
});

// --- /data ---------------------------------------------------------------------------

/** Connects without waiting: the app waits for /data on the virtual clock. */
const connecting = (t, ctx) => {
  const run = ctx.gladys.connect();
  run.catch(() => {});
  t.after(() => ctx.clock.advance(10_000));
};

test('/data unreadable, then hanging: said, read again every 10 s, never written over', async (t) => {
  for (const kind of ['failLoad', 'hangLoad']) {
    const store = memoryStore({ lastReadAt: null, streams: [] });
    store[kind] = true;
    const ctx = await setup(t, { server: { paths: [path('door')] }, store, connect: false });
    connecting(t, ctx);
    await until(ctx, () => /\/data/.test(ctx.status()?.message?.en), 'the status', { step: 500 });
    await ctx.clock.advance(60_000);
    await ctx.app.save();
    assert.equal(store.saves, 0);
    assert.equal(ctx.reads(), 0);
    if (kind === 'hangLoad') {
      assert.equal(store.loads, 1, 'one read at a time');
      continue;
    }
    assert.ok(store.loads >= 5 && store.loads <= 8, `${store.loads} loads in about 60 s`);
    store.failLoad = false;
    await until(ctx, () => ctx.app.reach === 'ok', 'connected', { step: 1000 });
  }
});

test('/data that cannot be written, or hangs: the reads go on', async (t) => {
  for (const kind of ['failSave', 'hangSave']) {
    const store = memoryStore();
    store[kind] = true;
    const ctx = await setup(t, { server: { paths: [path('door')] }, store, connect: false });
    connecting(t, ctx);
    await until(ctx, () => ctx.reads() >= 3 && !ctx.app.readPromise, 'three reads', { step: 1000 });
    assert.equal(ctx.status().connected, true);
    if (kind === 'hangSave') assert.equal(store.saves, 1, 'no pile of writes');
  }
});

// --- Devices and limits --------------------------------------------------------------

test('a stream added: its values at once if the read is recent, never old ones', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] }, created: [] });
  const device = buildStreamDevice(ctx.gladys, 'door');
  await ctx.gladys.fake.deviceCreated(device);
  assert.equal(ctx.state('door', 'live'), 1);
  assert.equal(ctx.badge('door').transport, 'local');
  ctx.mtx.override['/v3/paths/list'] = (_req, res) => res.destroy();
  await ctx.next();
  const states = ctx.gladys.fake.states.length;
  await ctx.gladys.fake.deviceUpdated(device);
  assert.equal(ctx.gladys.fake.states.length, states, 'nothing old as new');
  assert.equal(ctx.badge('door').transport, 'unreachable');
});

test('names with a slash, pages, and a list read in part', async (t) => {
  const many = Array.from({ length: 450 }, (_, i) => path(`cams/c${String(i).padStart(3, '0')}`));
  const ctx = await setup(t, {
    server: { paths: many },
    created: ['cams/c001', 'cams/c449', 'gone'],
  });
  assert.equal(ctx.reads(), 3, 'three pages');
  assert.equal(ctx.state('cams/c449', 'live'), 1);
  assert.equal(ctx.state('gone', 'live'), 0);
  assert.equal(ctx.gladys.fake.discoveredDevices.length, LIMITS.DISCOVERED + 1);
  assert.match(ctx.status().message.en, /250 not offered/);
  assert.equal(ctx.serverState('streams_live'), 450);
  // More items announced than given: a missing path proves nothing.
  const states = ctx.gladys.fake.states.length;
  ctx.mtx.override['/v3/paths/list'] = (_req, res) => {
    res.writeHead(200);
    res.end(JSON.stringify({ itemCount: 450, pageCount: 1, items: [many[0]] }));
  };
  await ctx.next();
  assert.equal(ctx.state('cams/c449', 'live'), 1);
  assert.ok(
    !ctx.gladys.fake.states
      .slice(states)
      .some((s) => /c449|server/.test(s.device_feature_external_id)),
  );
});

test('a path gone between two pages: the list proves nothing about the one it hid', async (t) => {
  const many = Array.from({ length: 250 }, (_, i) => path(`c${String(i).padStart(3, '0')}`));
  const ctx = await setup(t, { server: { paths: many }, created: ['c200'] });
  const states = ctx.gladys.fake.states.length;
  let pages = 0;
  ctx.mtx.override['/v3/paths/list'] = (req, res) => {
    const all = [...ctx.mtx.paths.values()];
    const page = Number(new URL(req.url, 'http://x').searchParams.get('page'));
    const items = all.slice(page * 200, (page + 1) * 200);
    res.writeHead(200);
    res.end(JSON.stringify({ itemCount: all.length, pageCount: 2, items }));
    ctx.mtx.paths.delete('c000');
    pages += 1;
  };
  await ctx.next();
  assert.equal(pages, 2);
  assert.ok(ctx.gladys.fake.states.slice(states).every((x) => x.state !== 0));
  assert.equal(ctx.badge('c200').degraded, undefined);
  assert.equal(ctx.state('c200', 'live'), 1);
});

test('an empty list is a list: no stream; redirections and odd names are left out', async (t) => {
  const ctx = await setup(t, { server: { paths: [] }, created: ['door'] });
  assert.equal(ctx.serverState('streams_live'), 0);
  assert.equal(ctx.state('door', 'live'), 0);
  ctx.mtx.set('door', 'live');
  ctx.mtx.set('moved', 'dead', { source: { type: 'redirect', id: '' } });
  ctx.mtx.set('x'.repeat(200), 'live');
  await ctx.next();
  assert.deepEqual(
    ctx.gladys.fake.discoveredDevices.map((d) => d.name),
    ['MediaMTX', 'door'],
  );
  ctx.mtx.paths.delete('door');
  await ctx.next();
  assert.equal(ctx.state('door', 'live'), 0, 'an odd name hides nothing');
});

test('at most 290 states a minute, and no stream is always left out', async (t) => {
  const names = Array.from({ length: 120 }, (_, i) => `cam${i}`);
  const ctx = await setup(t, { server: { paths: names.map((n) => path(n)) } });
  const sent = [];
  const publish = ctx.gladys.publishChangedStates.bind(ctx.gladys);
  ctx.gladys.publishChangedStates = async (list) => {
    const result = await publish(list);
    sent.push([ctx.clock.elapsed, result.count]);
    return result;
  };
  for (let i = 0; i < 12; i += 1) {
    for (const n of names)
      ctx.mtx.traffic(n, { bytesIn: 1e6 + i * 4000, bytesOut: 1e6 + i * 8000 });
    await ctx.next();
  }
  for (const [at] of sent) {
    const minute = sent.filter(([x]) => x > at - 60_000 && x <= at);
    assert.ok(minute.reduce((s, [, n]) => s + n, 0) <= LIMITS.STATES_PER_MINUTE);
  }
  for (const n of names) assert.ok(ctx.state(n, 'rate_in') > 0, n);
});

test('the same server, another account: the old read is dropped', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] }, connect: false });
  const held = [];
  ctx.mtx.override['/v3/paths/list'] = (_req, res) => held.push(res);
  await ctx.gladys.connect();
  await until(ctx, () => held.length === 1, 'the first read sent');
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, url: '' });
  assert.match(ctx.status().message.en, /Type the address/);
  await until(
    ctx,
    () => held[0].destroyed || held[0].socket?.destroyed,
    'the old request aborted',
    {
      timeout: 3000, // well before its own deadlines
    },
  );
  await ctx.clock.advance(120_000);
  assert.match(ctx.status().message.en, /Type the address/);
  assert.equal(ctx.reads(), 1);
});

test('after shutdown: no timer, no request, nothing said', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  ctx.app.shutdown();
  const before = [ctx.reads(), ctx.gladys.fake.requests.length];
  await ctx.clock.advance(3600_000);
  assert.deepEqual([ctx.reads(), ctx.gladys.fake.requests.length], before);
  assert.equal(ctx.clock.pending, 0);
});

test('no password, no camera address: logs, statuses, states, widget, /data', async (t) => {
  const ctx = await setup(t, { server: { paths: house() } });
  ctx.mtx.set('door', 'dead');
  await ctx.next();
  // The settings answer is damaged right after the address of a camera.
  ctx.mtx.override[SETTINGS] = (_req, res) => {
    res.writeHead(200);
    res.end(`{"source":"rtsp://admin:${CAMERA_PASSWORD}@192.0.2.10`);
  };
  ctx.mtx.set('new', 'dead');
  await ctx.next();
  ctx.mtx.override['/v3/paths/list'] = (_req, res) => {
    res.writeHead(500);
    res.end(`{"error":"rtsp://admin:${CAMERA_PASSWORD}@192.0.2.10"}`);
  };
  await ctx.next();
  const ack = await within(ctx.gladys.fake.action('test_connection'));
  const everything = JSON.stringify([
    ctx.logs,
    ctx.gladys.fake.requests,
    ctx.gladys.fake.sceneEvents,
    (await ctx.gladys.fake.widgetGet('streams')).data,
    ack,
    ctx.store.data,
  ]);
  for (const secret of [PASSWORD, CAMERA_PASSWORD, '192.0.2.10', 'Basic ']) {
    assert.ok(!everything.includes(secret), secret);
  }
  assert.ok(ctx.mtx.asked().includes('new'));
});

test('the test button answers within its budget', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] }, connect: false });
  ctx.mtx.override['/v3/paths/list'] = () => {};
  await ctx.gladys.connect();
  await until(ctx, () => ctx.reads() === 1, 'the read');
  const ack = ctx.gladys.fake.action('test_connection');
  await ctx.clock.advance(TIMINGS.testBudget + 1);
  assert.match((await within(ack)).error, /within 25 s/);
});
