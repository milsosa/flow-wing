import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import { asResult, flow, FlowError, type Scope } from '@flow-wing/core';
import { describe, it, vi } from 'vitest';
import { inviteAll } from '../samples/failures/as-result.ts';
import { cancelSignup } from '../samples/failures/cancel.ts';
import { closeFile } from '../samples/failures/close-file.ts';
import { calls, placeOrder } from '../samples/failures/defaults.ts';
import { chargeCard as chargeWithKey } from '../samples/failures/idempotency-key.ts';
import { limitAllTries } from '../samples/failures/limit-for-all-tries.ts';
import { otherService } from '../samples/failures/other-service.ts';
import { passSignal } from '../samples/failures/pass-signal.ts';
import { limitTime } from '../samples/failures/time-limit.ts';
import { tryAgain } from '../samples/failures/try-again.ts';
import { chargeWithRefund } from '../samples/failures/undo-by-key.ts';
import { undoUploads } from '../samples/failures/undo.ts';
import { callsSoFar, waitAsTold } from '../samples/failures/when-server-says.ts';
import { CardDeclined, whichErrors } from '../samples/failures/which-errors.ts';
import { inFlow, near, never, spy, timed } from './helpers.ts';

const broken = () => {
  throw new Error('no connection');
};

describe.concurrent('docs/failures.md', { timeout: 20_000 }, () => {
  it('another service', async () => {
    assert.equal(await otherService(broken, () => 2)('EUR'), 2);
  });

  it('a failure as a value', async () => {
    const sendInvite = (guest: string) => (guest === 'luis' ? broken() : guest);
    const { results, invited } = await inFlow((run) => inviteAll(run, ['ana', 'luis', 'eva'], sendInvite));
    assert.deepEqual(invited, [
      { ok: true, value: 'ana' },
      { ok: true, value: 'eva' },
    ]);
    assert.ok(results[1]?.ok === false && results[1].error instanceof FlowError);
  });

  it('a time limit', async () => {
    const { ms } = await timed(() => inFlow((run) => limitTime(run, never, 1)));
    near(ms, 2000);
  });

  it('three tries of two seconds each', async () => {
    const callPaymentService = spy(never);
    const { ms } = await timed(() => inFlow((run) => tryAgain(run, callPaymentService, 1)));
    assert.equal(callPaymentService.calls.length, 3);
    assert.ok(ms >= 6280 && ms < 6900, `${ms} ms`); // the waits are 100 to 200 and 200 to 400
  });

  it('a declined card is not tried again, something else is', async () => {
    for (const [error, tries] of [
      [new CardDeclined(), 1],
      [new Error('no connection'), 3],
    ] as const) {
      const callPaymentService = spy(() => Promise.reject(error));
      await assert.rejects(inFlow((run) => whichErrors(run, callPaymentService, 1)));
      assert.equal(callPaymentService.calls.length, tries);
    }
  });

  it('waits as long as the server says', async () => {
    const { ms, error } = await timed(() => inFlow((run) => waitAsTold(run, '1')));
    assert.equal(error, undefined);
    near(ms, 1000);
    assert.equal(callsSoFar(), 2);
    await assert.rejects(inFlow((run) => waitAsTold(run, 'unknown')));
    assert.equal(callsSoFar(), 3);
  });

  it('defaults', async () => {
    const { ms, error } = await timed(() => placeOrder({ id: 1 }));
    assert.deepEqual(calls, { chargeCard: 3, shipParcel: 1 });
    assert.ok(ms > 1280 && ms < 1900, `${ms} ms`);
    assert.equal((error as FlowError).message, 'placeOrder > shipParcel: took longer than 1000 ms');
  });

  it('an idempotency key, which stays the same when a charge is tried again', async () => {
    const keys: (string | null)[] = [];
    const payments = vi.spyOn(globalThis, 'fetch').mockImplementation(async (_, request) => {
      keys.push(new Headers(request?.headers).get('Idempotency-Key'));
      if (keys.length === 1) throw new Error('no connection');
      return new Response();
    });
    const charge = flow('charge', async (order: { id: string }, { run }) => {
      await run(chargeWithKey, order, { retry: { attempts: 2, delay: 0 } });
      await run(chargeWithKey, order);
    });
    await charge({ id: 'o1' }, { id: 'o1' });
    payments.mockRestore();
    assert.deepEqual(keys, ['o1 > charge > chargeCard', 'o1 > charge > chargeCard', 'o1 > charge > chargeCard #2']);
  });

  it('a limit for all tries together', async () => {
    const chargeCard = spy(never);
    const { ms, error } = await timed(() => inFlow((run) => limitAllTries(run, chargeCard, { id: 1 })));
    near(ms, 5000);
    assert.match((error as FlowError).message, /longer than 5000 ms/);
    assert.ok(chargeCard.calls.length > 1);
  });

  it('cancelling', async () => {
    const signup = flow('signup', (email: string, { run }) => run(never, email));
    const { ms, error } = await timed(() => cancelSignup(signup, 'jane@example.com'));
    near(ms, 5000);
    assert.deepEqual((error as FlowError).path, ['signup', 'never']);
  });

  it('passes the signal on', async () => {
    const fetch = spy<[url: string, options: { signal: AbortSignal }], Promise<Response>>(
      async () => new Response('jane'),
    );
    const loadUser = passSignal(fetch);
    let given: AbortSignal | undefined;
    const load = (id: string, scope: Scope) => loadUser(id, { ...scope, signal: (given = scope.signal) });
    assert.equal(await inFlow((run) => run(load, '1')), 'jane');
    assert.ok(given);
    assert.equal(fetch.calls[0]?.[1].signal, given);
  });

  it('undoing, the last one first', async () => {
    const did: string[] = [];
    const does = (name: string) => () => void did.push(name);
    const publishPhoto = undoUploads({
      uploadPhoto: does('upload photo'),
      deletePhoto: does('delete photo'),
      uploadPreview: does('upload preview'),
      deletePreview: does('delete preview'),
      saveRecord: broken,
    });
    await assert.rejects(publishPhoto({ name: 'beach' }));
    assert.deepEqual(did, ['upload photo', 'upload preview', 'delete preview', 'delete photo']);
  });

  it('publishing the same photo twice: undoing the second leaves the first', async () => {
    const [photos, previews] = [new Set<string>(), new Set<string>()];
    let records = 0;
    const publishPhoto = undoUploads({
      uploadPhoto: ({ id }) => void photos.add(id),
      deletePhoto: ({ id }) => void photos.delete(id),
      uploadPreview: ({ id }) => void previews.add(id),
      deletePreview: ({ id }) => void previews.delete(id),
      saveRecord: () => (++records === 2 ? broken() : undefined),
    });
    await publishPhoto({ name: 'beach' });
    const first = [...photos];
    await assert.rejects(publishPhoto({ name: 'beach' }));
    assert.equal(first.length, 1);
    assert.deepEqual([[...photos], [...previews]], [first, first]);
  });

  it.each([() => 3, broken])('a file is closed in any case', async (readRows) => {
    const close = spy(async () => {});
    let wasOpen = false;
    const importRows = async () => {
      await sleep(10);
      wasOpen = close.calls.length === 0;
      return readRows();
    };
    await timed(() => closeFile({ openFile: () => ({ [Symbol.asyncDispose]: close }), importRows })('rows.csv'));
    assert.ok(wasOpen, 'the file was closed while its rows were imported');
    assert.equal(close.calls.length, 1);
  });
});

// Not with the others, because they would share its `fetch`.
it('a refund for the charge with the key that timed out, and not for another one', async () => {
  const charges = new Set<string>();
  const refundKeys: string[] = [];
  const payments = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, request) => {
    const key = new Headers(request?.headers).get('Idempotency-Key')!;
    if (url === 'https://payments.example/refunds') {
      refundKeys.push(key);
      charges.delete(JSON.parse(String(request?.body)).chargeKey);
    } else {
      charges.add(key);
      if (charges.size === 2) throw new Error('no answer'); // but the charge has arrived
    }
    return new Response();
  });
  const charge = chargeWithRefund(chargeWithKey);
  const payTwice = flow('payTwice', async (order: { id: string }, { run }) => {
    await run(asResult(charge), order);
    await run(asResult(charge), order);
  });
  await payTwice({ id: 'o1' }, { id: 'run-1' });
  payments.mockRestore();
  assert.deepEqual([...charges], ['run-1 > payTwice > chargeCard']);
  assert.deepEqual(refundKeys, ['run-1 > payTwice > undo chargeCard #2']);
});
