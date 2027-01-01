// -----------------------------------------------------------------------------
// The real clock, sped up 30 times: the period of the reads, measured (wide
// margins: a timer is late under load, never early).
// -----------------------------------------------------------------------------

import { test } from 'node:test';
import { path } from './helpers/fakeMediamtx.js';
import { setup, within } from './helpers/setup.js';
import { measurePeriod, realClock, spyOn } from './kit/clock.mjs';

test('real clock x30: the reads come at the interval (30 s)', async (t) => {
  const clock = realClock({ speed: 30 });
  t.after(() => clock.close());
  const ctx = await setup(t, { server: { paths: [path('door')] }, clock, connect: false });
  const spy = spyOn(ctx.app, 'readOnce', clock);
  t.after(() => spy.restore());
  await within(ctx.gladys.connect(), 'connect');
  await measurePeriod(spy, { count: 4, period: 30_000, max: 75_000, timeoutMs: 20_000 });
});
