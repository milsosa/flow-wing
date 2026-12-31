import { describe, expect, it } from 'vitest';
import { flow } from '../src/index.ts';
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
    const callIt = () => inner();
    const error = await failure(flow('outer', (_, { run }) => run(callIt))());
    expect(error.path).toEqual(['outer', 'callIt']);
    expect((error.cause as FlowError).path).toEqual(['inner', 'boom']);
  });

  it('wrap thrown values that are not errors', async () => {
    const refuse = () => Promise.reject('nope');
    const error = await failure(flow('f', (_, { run }) => run(refuse))());
    expect([error.message, error.cause]).toEqual(['f > refuse: nope', 'nope']);
  });
});
