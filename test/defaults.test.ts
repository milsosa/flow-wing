import { describe, expect, it, vi } from 'vitest';
import { asResult, createFlow, each, flow, withUndo } from '../src/index.ts';
import type { StepOptions } from '../src/index.ts';
import { boom, failure, sleep } from './helpers.ts';

const threeAttempts: StepOptions = { retry: { attempts: 3, delay: 0 } };
const flowWithRetry = createFlow(threeAttempts);

describe('defaults of createFlow', () => {
  it('count for every step, wherever it is called', async () => {
    const step = vi.fn(boom);
    const inner = flow('inner', (_, { run }) => run(step));
    const ways = {
      alone: flowWithRetry('f', (_, { run }) => run(step)),
      'in a flow inside': flowWithRetry('f', (_, { run }) => run(inner)),
      'in each': flowWithRetry('f', (_, { run }) => run(each(step), [undefined])),
      'in asResult': flowWithRetry('f', (_, { run }) => run(asResult(step))),
      'as an undo': flowWithRetry('f', (_, { run }) => run(withUndo(() => {}, step)).then(boom)),
      'as an undo of a flow': flowWithRetry('f', (_, { run }) =>
        run(withUndo(boom, inner), undefined, { retry: false }),
      ),
    };
    for (const [way, f] of Object.entries(ways)) {
      step.mockClear();
      await f().catch(() => {});
      expect(step, way).toHaveBeenCalledTimes(3);
    }
  });

  it('never count for a flow or each as a whole, so tries do not multiply', async () => {
    const inner = vi.fn(boom);
    await failure(flowWithRetry('f', (_, { run }) => run(flow('inner', inner)))());
    expect(inner).toHaveBeenCalledOnce();
  });

  it('never cut off a flow whose steps together take longer', async () => {
    const wait = () => sleep(30);
    const inner = flow('inner', async (_, { run }) => {
      for (let i = 0; i < 3; i++) await run(wait);
      return 'done';
    });
    expect(await createFlow({ timeout: 60 })('f', (_, { run }) => run(inner))()).toBe('done');
  });

  it('are replaced as a whole by the option of a step, turned off by false, and kept if it is left out', async () => {
    const wait = vi.fn(() => 0);
    const f = createFlow({ timeout: 10, retry: wait });
    const step = vi.fn(boom);
    const callsWith = async (options?: object) => {
      step.mockClear();
      wait
        .mockReset()
        .mockReturnValueOnce(0)
        .mockReturnValue(false as never);
      await failure(f('f', (_, { run }) => run(step, undefined, options))());
      return [step.mock.calls.length, wait.mock.calls.length];
    };
    expect(await callsWith()).toEqual([2, 2]);
    expect(await callsWith({ timeout: 5 })).toEqual([2, 2]);
    expect(await callsWith({ retry: undefined })).toEqual([2, 2]); // such as from JavaScript
    expect(await callsWith({ retry: { attempts: 4, delay: 0 } })).toEqual([4, 0]);
    expect(await callsWith({ retry: false })).toEqual([1, 0]);

    const slow = () => sleep(20).then(() => 'done');
    expect(await f('f', (_, { run }) => run(slow, undefined, { timeout: false }))()).toBe('done');
    expect((await failure(f('f', (_, { run }) => run(slow))())).cause).toMatchObject({ name: 'TimeoutError' });
  });

  it('of a flow inside, made with its own createFlow, are used there, all of them', async () => {
    const step = vi.fn(boom);
    const own = createFlow({ timeout: 1000 })('own', (_, { run }) => run(step));
    await failure(flowWithRetry('f', (_, { run }) => run(own))());
    expect(step).toHaveBeenCalledOnce();
  });

  it('give each try the full time, also when only one of the two is a default', async () => {
    const hang = vi.fn(() => new Promise<never>(() => {}));
    await failure(flowWithRetry('f', (_, { run }) => run(hang, undefined, { timeout: 5 }))());
    await failure(createFlow({ timeout: 5 })('f', (_, { run }) => run(hang, undefined, threeAttempts))());
    expect(hang).toHaveBeenCalledTimes(6);
  });

  it('count for all the flows that it makes, together with the options of the flow', async () => {
    const step = vi.fn(boom);
    await failure(flowWithRetry('f', (_, { run }) => run(step), { retry: { attempts: 2, delay: 0 } })());
    expect(step).toHaveBeenCalledTimes(6);
  });

  it('fail at once if they are wrong', () => {
    expect(() => createFlow({ timeout: 0 })).toThrow(RangeError);
    expect(() => flowWithRetry('f', boom, { timeout: 0 })).toThrow(RangeError);
  });
});
