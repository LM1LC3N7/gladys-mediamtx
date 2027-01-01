// -----------------------------------------------------------------------------
// Reads, states, badges, outages, refusals: the app on the simulated MediaMTX.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeConfig } from '../src/config.js';
import { LIMITS, TIMINGS } from '../src/constants.js';
import { buildStreamDevice } from '../src/devices.js';
import { credentialsMarks, memoryStore } from '../src/store.js';
import { CAMERA_PASSWORD, PASSWORD, path } from './helpers/fakeMediamtx.js';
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
    '/v3/config/paths/list',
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

test('settings or version refused (401, 403, 404): not a refusal, the streams are read', async (t) => {
  for (const status of [401, 403, 404]) {
    const ctx = await setup(t, { server: { paths: house() }, connect: false });
    for (const route of ['/v3/config/paths/list', '/v3/info']) {
      ctx.mtx.override[route] = (_req, res) => {
        res.writeHead(status);
        res.end();
      };
    }
    await ctx.gladys.connect();
    await ctx.settled();
    assert.equal(ctx.status().connected, true);
    assert.equal(ctx.state('door', 'live'), 1);
    assert.equal(ctx.serverState('streams_offline'), 3);
    assert.equal(ctx.store.data.refused, null);
    await ctx.next();
    assert.equal(ctx.mtx.count('/v3/config/paths/list'), 1, 'not asked at each read');
  }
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
  assert.ok(ctx.gladys.fake.states.length > before.states, 'sent again by the next read');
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
  await until(ctx, () => held[0].destroyed || held[0].socket?.destroyed, 'the old request aborted');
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
  ctx.mtx.override['/v3/config/paths/list'] = (_req, res) => {
    res.writeHead(200);
    res.end(`{"items":[{"source":"rtsp://admin:${CAMERA_PASSWORD}@192.0.2.10"`);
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
  assert.ok(ctx.mtx.count('/v3/config/paths/list') > 1);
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
