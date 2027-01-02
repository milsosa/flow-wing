import { expect, it } from 'vitest';
import { flow } from 'flow-wing';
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
  expect((await failure(f(undefined, { journal: cloudflare(step) }))).message).toBe('f > refuse: declined');
  expect(names).toEqual(['f > charge', 'f > refuse']);
  expect(records).toEqual([
    { ok: true, output: 200 },
    { ok: false, error: { name: 'RangeError', message: 'declined' } },
  ]);
});
