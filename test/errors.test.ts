import { describe, expect, it } from 'vitest';
import { flow } from '../src/index.ts';
import type { FlowError } from '../src/index.ts';
import { boom, failure } from './helpers.ts';

describe('errors', () => {
  it('records the path through nested flows and keeps the original error', async () => {
    const original = new Error('card declined');
    const charge = flow<number>('charge').pipe('createInvoice', () => {
      throw original;
    });
    const error = await failure(flow<number>('signup').pipe('payment', charge)(1));
    expect(error.path).toEqual(['signup', 'payment', 'createInvoice']);
    expect(error.message).toBe('signup > payment > createInvoice: card declined');
    expect(error.cause).toBe(original);
  });

  it('labels steps by function name, then by position', async () => {
    expect((await failure(flow('f').pipe(boom)())).path).toEqual(['f', 'boom']);
    const f = flow('f')
      .pipe(() => 1)
      .pipe(() => boom());
    expect((await failure(f())).path).toEqual(['f', 'step 2']);
  });

  it('keeps the outer path when a step calls another flow by hand', async () => {
    const inner = flow('inner').pipe(boom);
    const error = await failure(flow('outer').pipe('call', () => inner())());
    expect(error.path).toEqual(['outer', 'call']);
    expect((error.cause as FlowError).path).toEqual(['inner', 'boom']);
  });

  it('wraps thrown values that are not errors', async () => {
    const error = await failure(flow('f').pipe('x', () => Promise.reject('nope'))());
    expect([error.message, error.cause]).toEqual(['f > x: nope', 'nope']);
  });
});
