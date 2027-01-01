import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import * as wing from '../../src/index.ts';
import { CardDeclined, log, named, near, never, samplesOf, spy, timed } from './helpers.js';

const { all, sample, inFlow, testThatAllRan } = samplesOf('docs/failures.md');

describe.concurrent('docs/failures.md', { timeout: 20_000 }, () => {
  it('another service, and asResult', async () => {
    const { findRate } = await sample(
      "flow('findRate'",
      {
        loadRate: async () => {
          throw new Error('x');
        },
        loadRateElsewhere: async () => 2,
      },
      'findRate',
    );
    assert.equal(await findRate('EUR'), 2);
    const { results, invited } = await inFlow(
      'asResult(sendInvite)',
      {
        guests: ['a', 'b', 'c'],
        sendInvite: async (guest) => {
          if (guest === 'b') throw new Error('x');
          return guest;
        },
      },
      {},
      'results',
      'invited',
    );
    assert.deepEqual(invited, [
      { ok: true, value: 'a' },
      { ok: true, value: 'c' },
    ]);
    assert.ok(results[1].error instanceof wing.FlowError);
  });
  it('a time limit', async () => {
    const { ms } = await timed(() => inFlow('{ timeout: 2000 }); // milliseconds', { payment: 1, callBank: never }));
    near(ms, 2000);
  });
  it('three tries of two seconds each', async () => {
    let tries = 0;
    const { ms } = await timed(() =>
      inFlow('// 3 tries, of 2 seconds each', {
        payment: 1,
        callBank: (...given) => {
          tries++;
          return never(...given);
        },
      }),
    );
    assert.equal(tries, 3);
    assert.ok(ms >= 6280 && ms < 6900, `${ms} ms`); // the waits are 100 to 200 and 200 to 400
  });
  it('a declined card is not tried again, something else is', async () => {
    for (const [error, wanted] of [
      [new CardDeclined(), 1],
      [new Error('x'), 3],
    ]) {
      let tries = 0;
      await assert.rejects(
        inFlow('shouldRetry: ({ cause })', {
          payment: 1,
          CardDeclined,
          callBank: async () => {
            tries++;
            throw error;
          },
        }),
      );
      assert.equal(tries, wanted);
    }
  });
  it('waits as long as the server says', async () => {
    // The sample makes its own RateLimited, so the service gets it from the retry rule that the sample hands to run
    const { RateLimited, whenServerSays } = await sample(
      'class RateLimited',
      { run: async () => {}, loadCustomer: 0, id: 0 },
      'RateLimited',
      'whenServerSays',
    );
    let tries = 0;
    const load = async () => {
      if (++tries === 1) throw new RateLimited();
      return 'ok';
    };
    const start = Date.now();
    assert.equal(await wing.flow('f', (_, { run }) => run(load, 1, { retry: whenServerSays }))(), 'ok');
    near(Date.now() - start, 1000);
    await assert.rejects(
      wing.flow('f', (_, { run }) =>
        run(
          async () => {
            tries++;
            throw new Error('x');
          },
          1,
          { retry: whenServerSays },
        ),
      )(),
    );
    assert.equal(tries, 3);
  });
  it('defaults', async () => {
    const shown = log();
    let charges = 0;
    const parcels = spy('shipParcel', never);
    const { placeOrder } = await sample(
      'export const flow = createFlow',
      {
        console: shown,
        chargeCard: named('chargeCard', async () => {
          if (++charges < 3) throw new Error('x');
        }),
        shipParcel: parcels,
      },
      'placeOrder',
    );
    const { ms } = await timed(() => placeOrder({}));
    assert.equal(charges, 3);
    assert.equal(parcels.calls.length, 1);
    assert.ok(ms > 1280 && ms < 1900, `${ms} ms`);
    assert.match(shown.lines.join('\n'), /failed {4}placeOrder > shipParcel \(\d+ ms\): took longer than 1000 ms/);
  });
  it('a limit for all tries together', async () => {
    let tries = 0;
    const { ms, error } = await timed(() =>
      inFlow("flow('charge'", {
        order: {},
        chargeCard: (...given) => {
          tries++;
          return never(...given);
        },
      }),
    );
    const limit = Number(
      all
        .find((code) => code.includes("flow('charge'"))
        .match(/run\(charge, order, \{ timeout: ([\d_]+)/)[1]
        .replace('_', ''),
    );
    near(ms, limit);
    assert.match(error.message, new RegExp(`longer than ${limit} ms`));
    assert.ok(tries > 1);
  });
  it('cancelling', async () => {
    const signup = wing.flow('signup', (_, { run }) => run(named('slow', never)));
    const { ms, error } = await timed(() => sample('signup(email, { signal', { signup, email: '' }));
    near(ms, 5000);
    assert.deepEqual(error.path, ['signup', 'slow']);
    let given;
    const { loadUser } = await sample(
      'const loadUser',
      {
        fetch: async (_, { signal }) => {
          given = signal;
          return new Response('jane');
        },
      },
      'loadUser',
    );
    assert.equal(await wing.flow('f', (_, { run }) => run(loadUser, '1'))(), 'jane');
    assert.ok(given instanceof AbortSignal);
  });
  it('undoing, the last one first', async () => {
    const did = [];
    const does = (name) => named(name, async () => void did.push(name));
    const { publishPhoto } = await sample(
      'const savePhoto = withUndo',
      {
        uploadPhoto: does('uploadPhoto'),
        deletePhoto: does('deletePhoto'),
        uploadPreview: does('uploadPreview'),
        deletePreview: does('deletePreview'),
        saveRecord: async () => {
          throw new Error('x');
        },
      },
      'publishPhoto',
    );
    await assert.rejects(publishPhoto({}));
    assert.deepEqual(did, ['uploadPhoto', 'uploadPreview', 'deletePreview', 'deletePhoto']);
  });
  it('a file is closed in any case', async () => {
    for (const fails of [false, true]) {
      let closed = 0;
      const { importFile } = await sample(
        'await using',
        {
          openFile: async () => ({ [Symbol.asyncDispose]: async () => void closed++ }),
          importRows: async () => {
            assert.equal(closed, 0);
            if (fails) throw new Error('x');
          },
        },
        'importFile',
      );
      await importFile('a').catch(() => {});
      assert.equal(closed, 1);
    }
  });
});

testThatAllRan();
