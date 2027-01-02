import { expect, it } from 'vitest';
import { workTracker } from '../src/internal/marks.ts';
import { reportWork, WorkTracker } from '../src/internal/track-work.ts';

it('forgets work once it has ended, also around the tracker, so that memory does not grow', async () => {
  const outer = new WorkTracker(undefined);
  const inner = new WorkTracker(outer);
  const { signal } = new AbortController();
  const [first, second] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  for (const { promise } of [first, second]) reportWork(promise, { signal, [workTracker]: inner });
  expect([inner.running.size, [...outer.running]]).toEqual([2, [inner]]);

  first.resolve();
  await first.promise;
  expect([inner.running.size, outer.running.size]).toEqual([1, 1]);

  second.reject(new Error('no'));
  await second.promise.catch(() => {});
  expect([inner.running.size, outer.running.size]).toEqual([0, 0]);
});
