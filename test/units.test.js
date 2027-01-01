// -----------------------------------------------------------------------------
// The pure parts: configuration, answers of MediaMTX, rates, ids, /data.
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import * as fsp from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { normalizeConfig, parseAddress, parseFingerprint } from '../src/config.js';
import { CLASSES, LIMITS, TIMINGS } from '../src/constants.js';
import { buildStreamDevice, streamNameOf } from '../src/devices.js';
import { retryAfterOf } from '../src/http.js';
import { T, formatRate } from '../src/i18n.js';
import {
  classify,
  parseDemand,
  parsePath,
  parseVersion,
  rate,
  settingsRoute,
} from '../src/mediamtx.js';
import {
  addressMarks,
  credentialsMarks,
  emptyMemory,
  fileStore,
  normalizeMemory,
  serializeMemory,
} from '../src/store.js';

const fixture = async (name) =>
  JSON.parse(await readFile(new URL(`./fixtures/${name}`, import.meta.url), 'utf8')).items;

test('the address: port 9997 when none is typed, a path kept, no credentials', () => {
  const base = (v) => parseAddress(v).base;
  assert.equal(base('192.168.1.20'), 'http://192.168.1.20:9997');
  assert.equal(base(' http://nas.lan/ '), 'http://nas.lan:9997');
  assert.equal(base('https://nas.lan'), 'https://nas.lan:9997');
  assert.equal(base('http://nas.lan:80/mtx/'), 'http://nas.lan:80/mtx');
  assert.equal(base('https://nas.lan:443'), 'https://nas.lan:443');
  assert.equal(base('http://[fd00::1]:9997'), 'http://[fd00::1]:9997');
  assert.equal(base('[fd00::1]'), 'http://[fd00::1]:9997');
  assert.equal(parseAddress('').error, 'empty');
  assert.equal(parseAddress('http://u:p@nas').error, 'credentials');
  assert.equal(parseAddress('rtsp://u:p@cam/x').error, 'credentials');
  for (const bad of [
    'rtsp://cam:554/x',
    'http://nas?x=1',
    'http://nas#x',
    'http://0.0.0.0',
    'http://239.1.1.1',
    'http://255.255.255.255',
    'http://nas:0',
    'http://nas:70000',
    'http://na\ns',
    'http://[ff02::1]',
    'http://',
  ]) {
    assert.equal(parseAddress(bad).error, 'invalid', bad);
  }
});

test('the configuration: account, fingerprint, interval', () => {
  const ok = { url: 'nas', username: 'u', password: ' p ' };
  assert.equal(normalizeConfig(ok).error, null);
  assert.equal(normalizeConfig(ok).password, ' p ', 'sent as typed');
  assert.equal(normalizeConfig({ url: 'nas' }).error, null, 'no user: allowed');
  assert.equal(normalizeConfig({ url: 'nas', password: 'p' }).error, 'username_missing');
  assert.equal(normalizeConfig({ url: 'nas', username: 'u' }).error, 'password_missing');
  for (const bad of [{ username: 'a:b' }, { username: 'a\nb' }, { password: 'a\r\nb' }]) {
    assert.equal(normalizeConfig({ ...ok, ...bad }).error, 'credentials_invalid');
  }
  const pin = 'ab:'.repeat(31) + 'cd';
  assert.equal(parseFingerprint(`sha256 Fingerprint=${pin}`).fingerprint, 'AB'.repeat(31) + 'CD');
  assert.equal(parseFingerprint('abcd').error, 'invalid');
  assert.equal(normalizeConfig({ ...ok, fingerprint: pin }).error, 'fingerprint_http');
  assert.equal(normalizeConfig({ ...ok, url: 'https://nas', fingerprint: pin }).error, null);
  assert.equal(
    normalizeConfig({ ...ok, url: 'https://nas', fingerprint: 'x' }).error,
    'fingerprint_invalid',
  );
  for (const [value, ms] of [
    [15, 15e3],
    ['60', 60e3],
    [14, 30e3],
    ['', 30e3],
    [1.5, 30e3],
  ]) {
    assert.equal(normalizeConfig({ ...ok, poll_interval: value }).pollMs, ms, `${value}`);
  }
  assert.equal(normalizeConfig(null).error, 'address_empty');
  for (const [value, on] of [
    [undefined, true],
    [true, true],
    [false, false],
    ['false', false],
  ]) {
    assert.equal(normalizeConfig({ ...ok, detect_on_demand: value }).detectOnDemand, on);
  }
});

test('the answers of real servers: which streams are live', async () => {
  const live = (items) =>
    items
      .map(parsePath)
      .filter((p) => p.live)
      .map((p) => p.name);
  assert.deepEqual(live(await fixture('paths-1.23.0.json')), ['always-relay', 'pattern']);
  const old = (await fixture('paths-1.9.3.json')).map(parsePath);
  assert.deepEqual(
    old.map((p) => [p.name, p.live, p.readers, p.bytesIn]),
    [
      ['dead', false, 0, 0],
      ['pattern', true, 0, 78908],
    ],
  );
});

test('unknown stays unknown', () => {
  assert.equal(parsePath(null), null);
  assert.equal(parsePath({ name: 'a' }), null, 'no state');
  assert.equal(parsePath({ name: '', ready: true }), null);
  assert.equal(parsePath({ name: 'a b', ready: true }), null);
  const p = parsePath({ name: 'a', available: true, readerCount: '2', inboundBytes: null });
  assert.deepEqual([p.readers, p.bytesIn, p.bytesOut], [null, null, null]);
  const demand = (settings) => parseDemand({ name: 'a', ...settings }, 'a');
  assert.equal(demand({ sourceOnDemand: false, runOnDemand: ' ' }), false);
  assert.equal(demand({ sourceOnDemand: true }), true);
  assert.equal(demand({ sourceOnDemand: false, runOnDemand: 'ffmpeg' }), true);
  assert.equal(demand({}), null, 'not said');
  assert.equal(demand({ name: 'b', sourceOnDemand: false }), null, 'another path');
  assert.equal(parseVersion({ version: 'v1.23.0' }), 'v1.23.0');
  assert.equal(parseVersion({ version: '<b>' }), null);
  assert.equal(classify(undefined, false, false), CLASSES.UNKNOWN);
  assert.equal(classify({ live: false }, true, undefined), CLASSES.UNSURE);
  assert.equal(classify(undefined, true, undefined), CLASSES.UNSURE);
  assert.equal(classify({ live: false, available: true }, true, undefined), CLASSES.OFFLINE);
});

test('the rate: unknown without two comparable reads', () => {
  const at = (bytesIn, since = 's') => ({ bytesIn, since });
  const of = (a, b, ms, gap = 90_000) => rate(a, b, 'bytesIn', ms, gap);
  assert.equal(of(at(0), at(125_000), 1000), 1000);
  assert.equal(of(at(5), at(5), 30_000), 0);
  assert.equal(of(undefined, at(5), 30_000), null);
  assert.equal(of(at(0), at(5, 'other'), 30_000), null);
  assert.equal(of(at(10), at(5), 30_000), null);
  assert.equal(of(at(null), at(5), 30_000), null);
  assert.equal(of(at(0), at(5), 999), null);
  assert.equal(of(at(0), at(5), 90_001), null);
  assert.deepEqual(formatRate(999), { en: '999 kb/s', fr: '999 kb/s' });
  assert.deepEqual(formatRate(1250), { en: '1.3 Mb/s', fr: '1,3 Mb/s' });
});

test('Retry-After: seconds or a date of the same server', () => {
  const date = 'Fri, 01 Jan 2027 10:00:00 GMT';
  assert.equal(retryAfterOf('120', date), 120_000);
  assert.equal(retryAfterOf('Fri, 01 Jan 2027 10:05:00 GMT', date), 300_000);
  assert.equal(retryAfterOf('Fri, 01 Jan 2027 10:05:00 GMT', undefined), undefined);
  assert.equal(retryAfterOf(undefined, date), undefined);
  assert.equal(retryAfterOf('soon', date), undefined);
});

test('the texts of the badges: 200 characters at most (Gladys refuses more)', () => {
  for (const [key, text] of Object.entries(T.transport)) {
    for (const lang of ['en', 'fr']) assert.ok(text[lang].length <= 200, `${key}.${lang}`);
  }
});

test('the route of the settings: an expression or a slash in the name', () => {
  const base = '/v3/config/paths/get/';
  assert.equal(settingsRoute('house/front-door'), `${base}house/front-door`);
  assert.equal(settingsRoute('~^run/(.+)$'), `${base}~%5Erun/(.%2B)%24`);
  assert.equal(settingsRoute('~^a?b#c'), `${base}~%5Ea%3Fb%23c`);
});

test('the marks: two different bytes, from the address, the user and the password', () => {
  const salt = '0123456789abcdef';
  const of = (base, username, password) =>
    credentialsMarks(salt, { address: { base }, username, password });
  const first = of('http://a', 'u', 'p');
  assert.equal(first.length, 2);
  assert.notEqual(first[0], first[1]);
  for (const other of [
    of('http://b', 'u', 'p'),
    of('http://a', 'v', 'p'),
    of('http://a', 'u', 'q'),
  ]) {
    assert.notDeepEqual(other, first);
  }
  const marks = (base) => addressMarks(salt, { base });
  assert.notDeepEqual(marks('http://a'), marks('http://b'));
});

test('external ids: reversible, and only ours', () => {
  const gladys = createFakeGladys();
  for (const name of ['door', 'house/front-door', 'a.b_c~d', 'x:y']) {
    const { external_id: id } = buildStreamDevice(gladys, name);
    assert.equal(id.split(':').length, 4, id);
    assert.equal(streamNameOf(gladys, id), name);
  }
  for (const id of [
    null,
    'ext:test-integration:server:main',
    'ext:test-integration:stream:',
    'ext:test-integration:stream:a:live',
    'ext:test-integration:stream:%E0%A4%A',
    'ext:test-integration:stream:a%20b',
    'ext:other:stream:door',
  ]) {
    assert.equal(streamNameOf(gladys, id), null, `${id}`);
  }
});

// --- /data ---------------------------------------------------------------------------

async function folder(t) {
  const dir = await mkdtemp(join(tmpdir(), 'mediamtx-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

test('/data: no file, a round trip, a damaged file set aside', async (t) => {
  const dir = await folder(t);
  const file = join(dir, 'state.json');
  const store = fileStore(file);
  assert.equal(await store.load(), null);
  const memory = emptyMemory();
  memory.lastReadAt = 5;
  memory.streams.set('__proto__', { told: 'live', confName: 'all_others' });
  await Promise.all([store.save({ a: 1 }), store.save(serializeMemory(memory))]);
  const back = normalizeMemory(await store.load(), 10);
  assert.equal(back.lastReadAt, 5);
  assert.deepEqual([...back.streams], [['__proto__', { told: 'live', confName: 'all_others' }]]);
  assert.deepEqual(await readdir(dir), ['state.json']);
  for (const content of ['{"refused":', '', `"${'x'.repeat(1024 * 1024)}"`]) {
    await writeFile(file, content);
    assert.equal(await store.load(), null);
    assert.deepEqual(await readdir(dir), ['state.json.bad']);
  }
});

test('/data that cannot be read is not an empty /data', async (t) => {
  const dir = await folder(t);
  const file = join(dir, 'state.json');
  await mkdir(file);
  await assert.rejects(fileStore(file).load(), /not a regular file/);
  const good = join(dir, 'good.json');
  await writeFile(good, '{}');
  for (const [name, code] of [
    ['lstat', 'EACCES'],
    ['readFile', 'EIO'],
  ]) {
    const broken = {
      ...fsp,
      [name]: async () => {
        throw Object.assign(new Error('x'), { code });
      },
    };
    await assert.rejects(fileStore(good, broken).load(), new RegExp(code));
  }
  assert.equal(await readFile(good, 'utf8'), '{}', 'left as it is');
});

test('/data: repaired, bounded, a date in the future is not trusted', () => {
  const now = 1_000_000;
  const m = normalizeMemory(
    {
      refused: { salt: 'x', marks: [1, 2] },
      pause: { until: now + 99 * 3600_000, salt: '0123456789abcdef', marks: [1, 2] },
      lastReadAt: now + 5,
      streams: [
        null,
        { name: 3 },
        { name: 'a', told: 'x', confName: 'c'.repeat(200) },
        ...Array.from({ length: 2000 }, (_, i) => ({ name: `s${i}`, told: 'offline' })),
      ],
    },
    now,
  );
  assert.equal(m.refused, null);
  assert.equal(m.pause.until, now + TIMINGS.pauseMax);
  assert.equal(m.lastReadAt, now);
  assert.deepEqual(m.streams.get('a'), { told: null, confName: null });
  assert.equal(m.streams.size, LIMITS.KEPT_STREAMS);
  const pause = { until: now + 1000, salt: '0123456789abcdef', marks: [1] };
  for (const raw of [null, [], 'x', { streams: {} }, { pause }]) {
    assert.deepEqual(normalizeMemory(raw, now), emptyMemory());
  }
});
