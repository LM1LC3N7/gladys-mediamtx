// -----------------------------------------------------------------------------
// The scene events and the widget.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { GladysApiError, validateWidgetContent } from '@gladysassistant/integration-sdk';
import { CLASSES } from '../src/constants.js';
import { buildStreamDevice } from '../src/devices.js';
import { memoryStore } from '../src/store.js';
import { streamsWidget } from '../src/widget.js';
import { SETTINGS, path } from './helpers/fakeMediamtx.js';
import { setup } from './helpers/setup.js';

const OFF = ['stream_offline', 'door', 'no_video'];
const ON = ['stream_online', 'door', undefined];

test('a cut is told after two reads in a row, once; the return at once', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door'), path('yard')] } });
  ctx.mtx.set('door', 'dead');
  await ctx.next();
  assert.deepEqual(ctx.events(), []);
  await ctx.next();
  assert.deepEqual(ctx.events(), [OFF]);
  assert.equal(ctx.gladys.fake.sceneEvents[0].data.stream, 'ext:test-integration:stream:door');
  await ctx.next();
  assert.deepEqual(ctx.events(), [OFF]);
  ctx.mtx.set('door', 'live');
  await ctx.next();
  await ctx.next();
  assert.deepEqual(ctx.events(), [OFF, ON]);
});

test('one read without video between two good ones is not a cut', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  for (const state of ['dead', 'live', 'dead', 'live']) {
    ctx.mtx.set('door', state);
    await ctx.next();
  }
  assert.deepEqual(ctx.events(), []);
});

test('a path that leaves MediaMTX: told with its reason; a stream not added: never', async (t) => {
  const ctx = await setup(t, {
    server: { paths: [path('door'), path('other')] },
    created: ['door'],
  });
  ctx.mtx.paths.clear();
  await ctx.next();
  await ctx.next();
  assert.deepEqual(ctx.events(), [['stream_offline', 'door', 'removed']]);
  assert.match(ctx.badge('door').message.en, /not in MediaMTX/);
});

test('offline since the start: no event; live later: told', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door', 'dead')] } });
  await ctx.next();
  await ctx.next();
  assert.deepEqual(ctx.events(), []);
  ctx.mtx.set('door', 'live');
  await ctx.next();
  assert.deepEqual(ctx.events(), [ON]);
});

test('on demand: no event when it stops, even decided on settings just changed', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  // Put on demand while live: the settings known here are old.
  ctx.mtx.onDemand.set('door', 'source');
  ctx.mtx.set('door', 'dead');
  for (let i = 0; i < 4; i += 1) await ctx.next();
  ctx.mtx.set('door', 'live');
  await ctx.next();
  assert.deepEqual(ctx.events(), []);
});

test('live, on standby, then no longer on demand and without video: that is a cut', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  ctx.mtx.onDemand.set('door', 'source');
  ctx.mtx.set('door', 'dead');
  for (let i = 0; i < 3; i += 1) await ctx.next();
  assert.deepEqual(ctx.events(), []);
  ctx.mtx.onDemand.delete('door');
  // Known: the settings are not read again on their own.
  for (let i = 0; i < 25; i += 1) await ctx.next();
  assert.deepEqual(ctx.events(), []);
  assert.deepEqual(ctx.mtx.asked(), ['door']);
  // Saving the configuration asks again.
  await ctx.gladys.fake.configUpdated(ctx.raw);
  await ctx.next();
  await ctx.next();
  assert.deepEqual(ctx.events(), [OFF]);
  assert.deepEqual(ctx.mtx.asked(), ['door', 'door']);
});

test('on demand on a path that vanishes: no event, even put on demand while live', async (t) => {
  for (const since of ['start', 'later']) {
    const ctx = await setup(t, {
      server: { paths: [path('door', 'live', { confName: '~^do' }), path('dot', 'dead')] },
      connect: false,
    });
    ctx.mtx.set('dot', 'dead', { confName: '~^do' });
    if (since === 'start') ctx.mtx.onDemand.set('~^do', 'run');
    ctx.mtx.kept.add('~^do');
    await ctx.gladys.connect();
    await ctx.settled();
    assert.deepEqual(ctx.mtx.asked(), ['~^do'], 'known for the other path');
    ctx.mtx.onDemand.set('~^do', 'run');
    ctx.mtx.paths.delete('door');
    for (let i = 0; i < 3; i += 1) await ctx.next();
    assert.deepEqual(ctx.events(), [], since);
    assert.equal(ctx.badge('door').degraded, undefined);
  }
});

test('on demand, added while nobody watches: not known, and its first viewer is not a return', async (t) => {
  const ctx = await setup(t, { server: { paths: [] }, created: ['run/cam'] });
  ctx.mtx.onDemand.set('~^run/', 'run');
  await ctx.next();
  await ctx.next();
  assert.match(ctx.badge('run/cam').message.en, /on standby or cut/);
  ctx.mtx.set('run/cam', 'live', { confName: '~^run/' });
  await ctx.next();
  assert.equal(ctx.state('run/cam', 'live'), 1);
  ctx.mtx.paths.clear();
  await ctx.next();
  await ctx.next();
  assert.deepEqual(ctx.events(), []);
  assert.equal(ctx.badge('run/cam').degraded, undefined, 'known by now: on standby');
});

test('a publisher that leaves during a restart: its settings are found again, the cut is told', async (t) => {
  const store = memoryStore();
  const ctx = await setup(t, {
    server: { paths: [path('door', 'live', { confName: 'all_others' })] },
    store,
  });
  await ctx.next(); // what was told is written with the next read
  ctx.mtx.kept.add('all_others');
  ctx.app.shutdown();
  ctx.mtx.paths.clear();
  const again = await setup(t, { reuse: ctx.mtx, store, created: ['door'] });
  await again.next();
  assert.deepEqual(ctx.mtx.asked(), ['all_others']);
  assert.deepEqual(again.events(), [['stream_offline', 'door', 'removed']]);
});

test('a path taken out of mediamtx.yml, then put back on demand: no cut told', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  ctx.mtx.paths.clear();
  await ctx.next();
  ctx.mtx.set('door', 'dead');
  ctx.mtx.onDemand.set('door', 'source');
  for (let i = 0; i < 3; i += 1) await ctx.next();
  assert.deepEqual(ctx.events(), []);
  assert.deepEqual(ctx.mtx.asked(), ['door', 'door']);
});

test('the settings cannot be read: not known, no event; told once they can', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  ctx.mtx.override[SETTINGS] = (_req, res) => res.destroy();
  ctx.mtx.set('door', 'dead');
  await ctx.next();
  await ctx.next();
  await ctx.next();
  assert.equal(ctx.state('door', 'live'), 0);
  assert.equal(ctx.status().connected, true);
  assert.deepEqual(ctx.events(), []);
  assert.match(ctx.badge('door').message.en, /on standby or cut/);
  assert.match(ctx.status().message.en, /1 without video: on standby or cut, not known/);
  delete ctx.mtx.override[SETTINGS];
  await ctx.next();
  await ctx.next();
  assert.deepEqual(ctx.events(), [OFF]);
});

test('MediaMTX down: no event; a camera cut meanwhile is told at the return', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door'), path('yard')] } });
  ctx.mtx.set('door', 'dead');
  await ctx.next();
  ctx.mtx.override['/v3/paths/list'] = (_req, res) => res.destroy();
  await ctx.next();
  await ctx.next();
  assert.deepEqual(ctx.events(), []);
  delete ctx.mtx.override['/v3/paths/list'];
  await ctx.next(60_000);
  assert.deepEqual(ctx.events(), [], 'the count starts again after an outage');
  await ctx.next();
  assert.deepEqual(ctx.events(), [OFF]);
});

test('a cut during a restart of the integration is told', async (t) => {
  const store = memoryStore();
  const ctx = await setup(t, { server: { paths: [path('door')] }, store });
  ctx.app.shutdown();
  ctx.mtx.set('door', 'dead');
  const again = await setup(t, { reuse: ctx.mtx, store });
  await again.next();
  assert.deepEqual(again.events(), [OFF]);
});

test('an event Gladys does not accept is tried again, and counts only once accepted', async (t) => {
  const store = memoryStore();
  const ctx = await setup(t, { server: { paths: [path('door'), path('yard')] }, store });
  const publish = ctx.gladys.publishSceneEvent.bind(ctx.gladys);
  const tried = [];
  let answer = () => new GladysApiError(500, 'X', 'no');
  ctx.gladys.publishSceneEvent = async (key, data) => {
    tried.push(data.name);
    const err = answer(data.name);
    if (err) throw err;
    return publish(key, data);
  };
  ctx.mtx.set('door', 'dead');
  ctx.mtx.set('yard', 'dead');
  await ctx.next();
  await ctx.next();
  assert.deepEqual(tried, ['door'], 'Gladys away: the others wait for the next read');
  assert.equal(ctx.status().connected, true, 'not a failure of MediaMTX');
  assert.equal(store.data.streams.find((s) => s.name === 'door').told, 'live');
  // Refused for one stream only: the other one is told.
  answer = (name) => (name === 'door' ? new GladysApiError(422, 'X', 'no') : null);
  await ctx.next();
  assert.deepEqual(ctx.events(), [['stream_offline', 'yard', 'no_video']]);
  answer = () => null;
  await ctx.next();
  await ctx.next();
  assert.deepEqual(ctx.events(), [['stream_offline', 'yard', 'no_video'], OFF]);
});

test('Gladys floods (429): the other events wait for the next read', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door'), path('yard')] } });
  const tried = [];
  ctx.gladys.publishSceneEvent = async (_key, data) => {
    tried.push(data.name);
    throw new GladysApiError(429, 'X', 'no');
  };
  ctx.mtx.set('door', 'dead');
  ctx.mtx.set('yard', 'dead');
  await ctx.next();
  await ctx.next();
  assert.deepEqual(tried, ['door']);
});

test('a cut told, then not known any more (option off): the return is still told', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  ctx.mtx.set('door', 'dead');
  await ctx.next();
  await ctx.next();
  await ctx.gladys.fake.configUpdated({ ...ctx.raw, detect_on_demand: false });
  await ctx.next();
  ctx.mtx.set('door', 'live');
  await ctx.next();
  assert.deepEqual(ctx.events(), [OFF, ON]);
});

test('a stream deleted then added again starts afresh', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  const device = buildStreamDevice(ctx.gladys, 'door');
  await ctx.gladys.fake.deviceDeleted(device);
  assert.deepEqual(ctx.store.data.streams, []);
  ctx.mtx.set('door', 'dead');
  await ctx.next();
  await ctx.next();
  await ctx.gladys.fake.deviceCreated(device);
  await ctx.next();
  await ctx.next();
  assert.deepEqual(ctx.events(), []);
});

// --- Widget --------------------------------------------------------------------------

const row = (label, cls, extra = {}) => ({
  label,
  class: cls,
  readers: 0,
  rateIn: 0,
  ...extra,
});

test('the widget: valid, the cut streams first, ten rows at most', () => {
  const streams = [
    row('a-live', CLASSES.LIVE, { readers: 2, rateIn: 2400 }),
    row('standby', CLASSES.STANDBY),
    row('z-cut', CLASSES.OFFLINE),
    row('gone', CLASSES.REMOVED),
    row('maybe', CLASSES.UNSURE),
    row('b-live', CLASSES.LIVE, { readers: null, rateIn: null }),
  ];
  const content = streamsWidget('ok', streams);
  assert.deepEqual(validateWidgetContent(content), []);
  const { items } = content.components.find((c) => c.type === 'status');
  assert.deepEqual(
    items.map((i) => i.label),
    ['z-cut', 'gone', 'maybe', 'a-live', 'b-live', 'standby'],
  );
  assert.deepEqual(items[2].value, { en: 'On standby or cut', fr: 'En veille ou coupé' });
  assert.deepEqual(items[3].value, {
    en: 'Live · 2 viewers · 2.4 Mb/s',
    fr: 'En direct · 2 lecteurs · 2,4 Mb/s',
  });
  assert.equal(items[4].value.en, 'Live');
  const tiles = content.components.filter((c) => c.type === 'value');
  assert.deepEqual(
    tiles.map((c) => c.value),
    [2, 2],
    'no total of viewers when one is not known',
  );
  const many = Array.from({ length: 25 }, (_, i) => row(`${'n'.repeat(60)}${i}`, CLASSES.LIVE));
  const big = streamsWidget('ok', many);
  assert.deepEqual(validateWidgetContent(big), []);
  const rows = big.components.find((c) => c.type === 'status').items;
  assert.equal(rows.length, 10);
  assert.deepEqual(rows[9].value, { en: 'and 16 more', fr: 'et 16 de plus' });
});

test('the widget: nothing old while MediaMTX is down; empty; waiting', () => {
  const streams = [row('door', CLASSES.LIVE)];
  for (const [reach, list, text] of [
    ['down', streams, /cannot be read/],
    ['ok', [], /Discovery/],
    ['unknown', streams, /Waiting/],
  ]) {
    const content = streamsWidget(reach, list);
    assert.deepEqual(validateWidgetContent(content), []);
    assert.match(JSON.stringify(content), text);
    assert.doesNotMatch(JSON.stringify(content), /door/);
  }
});

test('the widget is refreshed when its content changes, not otherwise', async (t) => {
  const ctx = await setup(t, { server: { paths: [path('door')] } });
  const n = () => ctx.gladys.fake.widgetRefreshes.length;
  await ctx.next(); // the first rate
  const before = n();
  await ctx.next();
  assert.equal(n(), before);
  ctx.mtx.set('door', 'dead');
  await ctx.next();
  assert.equal(n(), before + 1);
});
