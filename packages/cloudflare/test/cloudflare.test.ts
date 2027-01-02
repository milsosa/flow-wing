import { expect, it } from 'vitest';
import { flow } from '@flow-wing/core';
import type { Scope } from '@flow-wing/core';
import { cloudflare } from '../src/index.ts';
import { failure } from '../../core/test/helpers.ts';

it('records each step with `step.do`, which never sees a failure and so has nothing to try again', async () => {
  const names: string[] = [];
  const records: unknown[] = [];
  const step = {
    do: async (name: string, work: () => Promise<unknown>) => {
      names.push(name);
      const record = await work();
      records.push(record);
      return record;
    },
  };
  const charge = (n: number) => n * 100;
  const refuse = () => Promise.reject(new RangeError('declined'));
  const f = flow('f', async (_, { run }) => {
    expect(await run(charge, 2)).toBe(200);
    await run(refuse);
  });
  expect((await failure(f(undefined, { journal: cloudflare({ instanceId: 'order-1' }, step) }))).message).toBe(
    'f > refuse: declined',
  );
  expect(names).toEqual(['f > charge', 'f > refuse']);
  expect(records).toEqual([
    { ok: true, output: 200 },
    { ok: false, error: { name: 'RangeError', message: 'declined' } },
  ]);
});

it('gives the same idempotency key after a crash between the work and the save', async () => {
  const keys: string[] = [];
  const charge = (_: void, { idempotencyKey }: Scope) => void keys.push(idempotencyKey);
  const f = flow('f', (_, { run }) => run(charge));
  const event = { instanceId: 'order-42' };
  const workDone = Promise.withResolvers<void>();
  const crashAfterWork = {
    do: async (_: string, work: () => Promise<unknown>) => {
      await work();
      workDone.resolve();
      return new Promise<never>(() => {});
    },
  };
  void f(undefined, { journal: cloudflare(event, crashAfterWork) });
  await workDone.promise;
  await f(undefined, { journal: cloudflare(event, { do: (_, work) => work() }) });
  expect(keys).toEqual(['order-42 > f > charge', 'order-42 > f > charge']);
});
