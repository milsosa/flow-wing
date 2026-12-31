import { describe, expect, it } from 'vitest';
import { flow, withUndo } from '../src/index.ts';
import type { FlowError } from '../src/index.ts';
import { boom, failure } from './helpers.ts';

describe('errors', () => {
  it('record the path through nested flows and keep the original error', async () => {
    const original = new Error('card declined');
    const createInvoice = () => Promise.reject(original);
    const payment = flow('payment', (_: number, { run }) => run(createInvoice));
    const error = await failure(flow('signup', (n: number, { run }) => run(payment, n))(1));
    expect(error.path).toEqual(['signup', 'payment', 'createInvoice']);
    expect(error.message).toBe('signup > payment > createInvoice: card declined');
    expect(error.cause).toBe(original);
  });

  it('keep the outer path when a step calls another flow by hand', async () => {
    const inner = flow('inner', (_, { run }) => run(boom));
    const callInner = () => inner();
    const error = await failure(flow('outer', (_, { run }) => run(callInner))());
    expect(error.path).toEqual(['outer', 'callInner']);
    expect((error.cause as FlowError).path).toEqual(['inner', 'boom']);
  });

  it('are not taken for one from inside the step, only because the other flow has the same name', async () => {
    const callInner = () => flow('outer', (_, { run }) => run(boom))();
    const error = await failure(flow('outer', (_, { run }) => run(callInner))());
    expect(error.path).toEqual(['outer', 'callInner']);
    expect(error.name).toBe('FlowError');
  });

  it('mention each failed undo once, also when a step passes on the error of another flow', async () => {
    const failing = (name: string) =>
      withUndo(
        Object.defineProperty(() => {}, 'name', { value: name }),
        () => Promise.reject(new Error(`no ${name}`)),
      );
    const inner = flow('inner', async (_, { run }) => {
      await run(failing('a'));
      await run(failing('b'));
      await run(boom);
    });
    const callInner = () => inner();
    const error = await failure(flow('outer', (_, { run }) => run(callInner))());
    expect(error.message).toBe(
      'outer > callInner: inner > boom: boom; could not undo: inner > undo b: no b; could not undo: inner > undo a: no a',
    );
    expect(error.undoErrors).toHaveLength(2);
  });

  it('are passed on as they are, so that the app gets the one that the flow threw', async () => {
    let thrown: unknown;
    const f = flow('f', async (_, { run }) => {
      await run(boom).catch((error: unknown) => {
        thrown = error;
        throw error;
      });
    });
    expect(await failure(f())).toBe(thrown);
  });

  it('wrap thrown values that are not errors', async () => {
    const refuse = () => Promise.reject('nope');
    const error = await failure(flow('f', (_, { run }) => run(refuse))());
    expect([error.message, error.cause]).toEqual(['f > refuse: nope', 'nope']);
  });
});
