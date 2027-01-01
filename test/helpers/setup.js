// -----------------------------------------------------------------------------
// The integration against the SDK's fake Gladys and the simulated MediaMTX,
// with the exact wiring of the container (src/handlers.js). The app's timers
// are virtual (they fire only on `advance`), the network is real (127.0.0.1):
// every wait is bounded in real time, so a test fails, it never hangs.
// -----------------------------------------------------------------------------

import { createFakeGladys } from '@gladysassistant/integration-sdk/testing';
import { MediamtxApp } from '../../src/app.js';
import { buildServerDevice, buildStreamDevice } from '../../src/devices.js';
import { registerHandlers } from '../../src/handlers.js';
import { memoryStore } from '../../src/store.js';
import { testClock } from '../kit/clock.mjs';
import { PASSWORD, USER, fakeMediamtx } from './fakeMediamtx.js';

/** A promise bounded in real time: rejects (never hangs) after `timeout` ms. */
export function within(promise, what = 'the promise', timeout = 8000) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${what} never settled`)), timeout);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Runs the virtual timers, `step` ms each turn, until `fn()` is true; throws after `timeout` real ms. */
export async function until(ctx, fn, what = 'the condition', { step = 0, timeout = 8000 } = {}) {
  const end = performance.now() + timeout;
  for (;;) {
    await ctx.clock.advance(step);
    const value = await fn();
    if (value) return value;
    if (performance.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 2));
  }
}

export async function setup(
  t,
  {
    server = {},
    config = {},
    created,
    memory = null,
    store = memoryStore(memory),
    reuse,
    clock = testClock(),
    connect = true,
    request,
    withServer = true,
  } = {},
) {
  const mtx = reuse ?? (await fakeMediamtx(server));
  if (!reuse) t.after(() => mtx.close());
  const raw = { url: mtx.url, username: USER, password: PASSWORD, poll_interval: 30, ...config };
  const ids = createFakeGladys();
  const names = created ?? [...mtx.paths.keys()];
  const devices = [
    ...(withServer ? [buildServerDevice(ids)] : []),
    ...names.map((name) => buildStreamDevice(ids, name)),
  ];
  const gladys = createFakeGladys({ config: raw, devices });
  const logs = [];
  const logger = Object.fromEntries(
    ['debug', 'info', 'warn', 'error'].map((l) => [
      l,
      (...a) => logs.push(`${l}: ${a.map((x) => (x instanceof Error ? x.stack : x)).join(' ')}`),
    ]),
  );
  const app = new MediamtxApp({
    gladys,
    logger,
    store,
    now: clock.now,
    mono: clock.monotonic,
    timers: clock.timers,
    request,
  });
  registerHandlers(gladys, app, logger);
  t.after(() => app.shutdown());
  const ctx = { mtx, gladys, app, clock, store, logs, raw };
  ctx.reads = () => mtx.count('/v3/paths/list');
  /** The read due now is over, and the next one is set. */
  ctx.settled = (step = 0) =>
    until(ctx, () => !app.readPromise && app.reach !== 'unknown', 'the end of the read', { step });
  /** The next read, done. */
  ctx.next = async (ms = 30_000) => {
    const before = app.lastReadMono;
    await clock.advance(ms);
    await until(ctx, () => app.lastReadMono !== before && !app.readPromise, 'the next read');
  };
  ctx.state = (name, feature) =>
    gladys.fake.lastState(`ext:test-integration:stream:${encodeURIComponent(name)}:${feature}`);
  ctx.serverState = (feature) =>
    gladys.fake.lastState(`ext:test-integration:server:main:${feature}`);
  ctx.badge = (name) =>
    gladys.fake.transports
      .filter(
        (b) => b.device_external_id === `ext:test-integration:stream:${encodeURIComponent(name)}`,
      )
      .at(-1);
  ctx.events = () => gladys.fake.sceneEvents.map((e) => [e.key, e.data.name, e.data.reason]);
  ctx.status = () => gladys.fake.connectionStatus;
  if (connect) {
    await within(gladys.connect(), 'connect');
    // After a restart, the first read waits for the interval.
    await ctx.settled(reuse ? 1000 : 0);
  }
  return ctx;
}
