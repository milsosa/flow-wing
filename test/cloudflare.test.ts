import { expect, it, vi } from 'vitest';
import { flow } from '../src/index.ts';
import { cloudflare } from '../src/cloudflare.ts';
import { failure } from './helpers.ts';

// Stands for the class that only exists on Cloudflare.
const { NonRetryableError } = vi.hoisted(() => ({ NonRetryableError: class extends Error {} }));
vi.mock('cloudflare:workflows', () => ({ NonRetryableError }));

it('saves each step with `step.do`, and tells the platform not to try a failed one again', async () => {
  const names: string[] = [];
  const thrown: unknown[] = [];
  const step = {
    do: async (name: string, work: () => Promise<unknown>) => {
      names.push(name);
      return work().catch((error: unknown) => (thrown.push(error), Promise.reject(error)));
    },
  };
  const charge = (n: number) => n * 100;
  const refuse = (reason: unknown) => Promise.reject(reason);
  const f = flow('f', async (reason: unknown, { run }) => {
    expect(await run(charge, 2)).toBe(200);
    await run(refuse, reason);
  });
  for (const reason of [new RangeError('declined'), 'declined']) {
    expect((await failure(f(reason, { saveWith: cloudflare(step) }))).message).toBe('f > refuse: declined');
  }
  expect(names).toEqual(['f > charge', 'f > refuse', 'f > charge', 'f > refuse']);
  for (const error of thrown) expect(error).toBeInstanceOf(NonRetryableError);
});
