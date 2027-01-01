// Runs the samples of the README and the guides as they are printed, with stand-ins for the services, and tests what the text
// says about them. A new sample fails the last test until it is run here too.
// This is JavaScript, because the samples are read from text, so their names have no types.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { match, P } from 'ts-pattern';
import ts from 'typescript';
import { describe, it, test } from 'vitest';
import * as wing from '../src/index.ts';
import { locks } from './standalone-plugins.ts';

const AsyncFunction = (async () => {}).constructor;
const used = new Set();
const all = new Map();
for (const doc of [
  'README.md',
  'MIGRATION.md',
  ...['steps', 'failures', 'watching', 'extending', 'saving'].map((name) => `docs/${name}.md`),
])
  all.set(
    doc,
    [...readFileSync(new URL(`../${doc}`, import.meta.url), 'utf8').matchAll(/```ts\n(.*?)```/gs)].map(
      ([, code]) => code,
    ),
  );

/** Runs the sample that has `part` in it, with these names around it, and gives back the names it makes. */
async function sample(doc, part, around = {}, ...gives) {
  const found = all.get(doc).filter((code) => code.includes(part));
  assert.equal(found.length, 1, `${doc}: ${found.length} samples with ${part}`);
  used.add(found[0]);
  const { outputText } = ts.transpileModule(found[0].replace(/^import .*$/gm, '').replace(/^export /gm, ''), {
    compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
  });
  const names = { ...wing, match, P, ...around };
  return new AsyncFunction(...Object.keys(names), `{${outputText}\nreturn { ${gives} };}`)(...Object.values(names));
}
/** The same for a sample that calls `run` without showing the flow around it. */
const inFlow = (doc, part, around, options, ...gives) =>
  wing.flow('f', (_, { run }) => sample(doc, part, { run, ...around }, ...gives))(undefined, options);
const named = (name, work = async () => name) =>
  Object.defineProperty((...given) => work(...given), 'name', { value: name });
const spy = (name, work = () => name) => {
  const step = named(name, async (...given) => {
    step.calls.push(given[0]);
    return work(...given);
  });
  step.calls = [];
  return step;
};
const never = (_, { signal }) =>
  new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
const timed = async (work) => {
  const start = Date.now();
  const error = await work().then(
    () => undefined,
    (failure) => failure,
  );
  return { ms: Date.now() - start, error };
};
const near = (ms, wanted) => assert.ok(ms > wanted - 20 && ms < wanted + 250, `${ms} ms, not ${wanted}`);
class CardDeclined extends Error {}
const log = () => {
  const lines = [];
  return {
    lines,
    info: (line) => lines.push(line),
    error: (line) => lines.push(line),
    log: (...line) => lines.push(line.join(' ')),
  };
};

describe.concurrent('samples', { timeout: 20_000 }, () => {
  const S = 'docs/steps.md';
  it('steps: a flow, with ordinary code between its steps', async () => {
    const around = {
      photo: { owner: 'ana' },
      checkSize: spy('checkSize'),
      upload: spy('upload'),
      createLink: spy('createLink'),
      sendLink: spy('sendLink'),
    };
    assert.equal((await sample(S, "flow('publishPhoto'", around, 'file')).file, 'upload');
    assert.deepEqual(around.sendLink.calls, [{ to: 'ana', link: 'createLink' }]);
    around.photo = { isPrivate: true };
    await sample(S, "flow('publishPhoto'", around);
    assert.equal(around.createLink.calls.length, 1);
  });
  it('steps: run, and a time limit for one step', async () => {
    const { ms, error } = await timed(() =>
      inFlow(S, 'run(loadRates)', {
        id: '1',
        loadRates: spy('loadRates'),
        loadUser: spy('loadUser'),
        loadOrders: named('loadOrders', never),
      }),
    );
    near(ms, 3000);
    assert.match(error.message, /^f > loadOrders: took longer/);
  });
  it('steps: an error names the whole way', async () => {
    const { sendReport } = await sample(
      S,
      "flow('loadAccount'",
      {
        loadUser: spy('loadUser'),
        loadOrders: named('loadOrders', async () => {
          throw new Error('no connection');
        }),
        sendEmail: spy('sendEmail'),
      },
      'sendReport',
    );
    await assert.rejects(sendReport('1'), { message: 'sendReport > loadAccount > loadOrders: no connection' });
  });
  it('steps: context', async () => {
    const { user } = await sample(
      S,
      'interface Services',
      { db: { createUser: async (email) => ({ email }) }, sendWelcome: spy('sendWelcome') },
      'user',
    );
    assert.deepEqual(user, { email: 'jane@example.com' });
  });
  it('steps: at once, and a failure cancels the others', async () => {
    const slow = (name) =>
      named(name, async () => {
        await sleep(100);
        return name;
      });
    const { createReport } = await sample(
      S,
      "flow('createReport'",
      { loadUser: slow('u'), loadOrders: slow('o'), loadPlan: slow('p'), write: (all) => all },
      'createReport',
    );
    const start = Date.now();
    assert.deepEqual(await createReport('1'), { user: 'u', orders: 'o', plan: 'p' });
    near(Date.now() - start, 100);
    let cancelled = false;
    const broken = await sample(
      S,
      "flow('createReport'",
      {
        loadUser: async () => {
          throw new Error('x');
        },
        loadOrders: (id, scope) =>
          never(id, scope).catch((e) => {
            cancelled = true;
            throw e;
          }),
        loadPlan: spy('p'),
        write: spy('w'),
      },
      'createReport',
    );
    await assert.rejects(broken.createReport('1'));
    await sleep(5);
    assert.ok(cancelled);
  });
  it('steps: each, two at a time, in the same order', async () => {
    let busy = 0,
      most = 0;
    const resize = async (n) => {
      most = Math.max(most, ++busy);
      await sleep(40 - n * 5);
      busy--;
      return n;
    };
    assert.deepEqual(
      (await inFlow(S, 'each(resize, { concurrency: 2 })', { resize, files: [1, 2, 3, 4, 5] }, {}, 'photos')).photos,
      [1, 2, 3, 4, 5],
    );
    assert.equal(most, 2);
  });
  it('steps: choosing a step, and matching a failure', async () => {
    const { pay } = await sample(
      S,
      "flow('pay'",
      {
        chargeCard: async ({ number }) => {
          if (!number) throw new CardDeclined();
          if (number === 'x') throw new Error('bank');
          return 'charged';
        },
        review: spy('review'),
        debit: spy('debit'),
      },
      'pay',
    );
    assert.equal(await pay({ type: 'transfer', amount: 2000 }), 'review');
    assert.equal(await pay({ type: 'transfer', amount: 20 }), 'debit');
    assert.equal(await pay({ type: 'voucher', code: 'A' }), 'used A');
    const { checkout } = await sample(S, "flow('checkout'", { pay, CardDeclined }, 'checkout');
    assert.equal(await checkout({ type: 'card', number: '1' }), 'charged');
    assert.equal(await checkout({ type: 'card' }), 'try another card');
    await assert.rejects(checkout({ type: 'card', number: 'x' }), /bank/);
  });

  const F = 'docs/failures.md';
  it('failures: another service, and asResult', async () => {
    const { findRate } = await sample(
      F,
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
      F,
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
  it('failures: a time limit', async () => {
    const { ms } = await timed(() => inFlow(F, '{ timeout: 2000 }); // milliseconds', { payment: 1, callBank: never }));
    near(ms, 2000);
  });
  it('failures: three tries of two seconds each', async () => {
    let tries = 0;
    const { ms } = await timed(() =>
      inFlow(F, '// 3 tries, of 2 seconds each', {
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
  it('failures: a declined card is not tried again, something else is', async () => {
    for (const [error, wanted] of [
      [new CardDeclined(), 1],
      [new Error('x'), 3],
    ]) {
      let tries = 0;
      await assert.rejects(
        inFlow(F, 'shouldRetry: ({ cause })', {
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
  it('failures: waits as long as the server says', async () => {
    // The sample makes its own RateLimited, so the service gets it from the retry rule that the sample hands to run
    const { RateLimited, whenServerSays } = await sample(
      F,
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
  it('failures: defaults', async () => {
    const shown = log();
    let charges = 0;
    const parcels = spy('shipParcel', never);
    const { placeOrder } = await sample(
      F,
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
  it('failures: a limit for all tries together', async () => {
    let tries = 0;
    const { ms, error } = await timed(() =>
      inFlow(F, "flow('charge'", {
        order: {},
        chargeCard: (...given) => {
          tries++;
          return never(...given);
        },
      }),
    );
    const limit = Number(
      all
        .get(F)
        .find((code) => code.includes("flow('charge'"))
        .match(/run\(charge, order, \{ timeout: ([\d_]+)/)[1]
        .replace('_', ''),
    );
    near(ms, limit);
    assert.match(error.message, new RegExp(`longer than ${limit} ms`));
    assert.ok(tries > 1);
  });
  it('failures: cancelling', async () => {
    const signup = wing.flow('signup', (_, { run }) => run(named('slow', never)));
    const { ms, error } = await timed(() => sample(F, 'signup(email, { signal', { signup, email: '' }));
    near(ms, 5000);
    assert.deepEqual(error.path, ['signup', 'slow']);
    let given;
    const { loadUser } = await sample(
      F,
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
  it('failures: undoing, the last one first', async () => {
    const did = [];
    const does = (name) => named(name, async () => void did.push(name));
    const { publishPhoto } = await sample(
      F,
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
  it('failures: a file is closed in any case', async () => {
    for (const fails of [false, true]) {
      let closed = 0;
      const { importFile } = await sample(
        F,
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

  const W = 'docs/watching.md';
  const shop = (flow = wing.flow) =>
    flow('placeOrder', async (_, { run }) => {
      await run(named('reserveStock'));
      await run(
        named('chargeCard', async () => {
          throw new Error('declined');
        }),
      );
    });
  it('watching: logTo, for all flows and for one run', async () => {
    const shown = log();
    await assert.rejects(
      sample(W, 'createFlow({ hooks: logTo(console) })', { console: shown, placeOrder: shop(), order: {} }),
    );
    assert.equal(shown.lines.length, 3);
    const { flow } = await sample(
      W,
      'createFlow({ hooks: logTo(console) })',
      { console: shown, placeOrder: async () => {}, order: {} },
      'flow',
    );
    await assert.rejects(shop(flow)());
    assert.equal(shown.lines.length, 6);
  });
  it('watching: a hook of your own', async () => {
    const shown = log();
    await assert.rejects(sample(W, 'const log: Hooks', { console: shown, placeOrder: shop(), order: {} }));
    assert.match(shown.lines[1], /^failed step placeOrder > chargeCard [\d.]+$/);
  });
  it('watching: each failed run is reported once', async () => {
    const reported = [];
    const { sentry } = await sample(
      W,
      'const sentry',
      { Sentry: { captureException: (error) => reported.push(error) } },
      'sentry',
    );
    const outer = wing.flow('outer', (_, { run }) => run(shop()));
    await assert.rejects(outer(undefined, { hooks: sentry }));
    assert.deepEqual(
      reported.map(({ path }) => path),
      [['outer', 'placeOrder', 'chargeCard']],
    );
  });
  it('watching: hooks for some steps', async () => {
    const alerts = [],
      depths = new Set(),
      shown = log();
    const { hooks } = await sample(
      W,
      'const hooks: Hooks[]',
      {
        console: shown,
        alertOnDecline: ({ name }) => alerts.push(name),
        openTelemetry: () => ({ onStart: ({ path }) => depths.add(path.length) }),
      },
      'hooks',
    );
    await assert.rejects(wing.flow('outer', (_, { run }) => run(shop()))(undefined, { hooks }));
    assert.deepEqual(alerts, ['chargeCard']);
    assert.deepEqual([...depths], [1, 2]);
  });
  it('watching: logging inside a step, next to hooks', async () => {
    const info = [];
    const context = { bank: { charge: async () => ({ code: 7 }) }, log: { info: (...line) => info.push(line) } };
    const { chargeCard } = await sample(
      W,
      'const chargeCard = async',
      { console: log(), context, order: {}, openTelemetry: () => ({}), placeOrder: async () => {} },
      'chargeCard',
    );
    await wing.flow('f', (_, { run }) => run(chargeCard, { id: 1 }))(undefined, { context });
    assert.deepEqual(info, [[{ orderId: 1, bankCode: 7 }, 'charged']]);
  });

  const E = 'docs/extending.md';
  const written = () => sample(E, 'export const callsPerSecond', {}, 'callsPerSecond', 'limits', 'caching');
  it('extending: the limit and the cache', async () => {
    const own = await written();
    const loads = spy('loadCustomer', ({ customerId }) => ({ customerId }));
    const { invoice } = await sample(
      E,
      "flow('invoice'",
      {
        ...own,
        loadOrder: async (id) => ({ customerId: id[0] }),
        loadCustomer: loads,
        sendInvoice: async ({ customer }) => customer,
      },
      'invoice',
    );
    await invoice('a1');
    await invoice('a2');
    assert.equal(loads.calls.length, 1);
    const start = Date.now();
    await Promise.all(['b', 'c', 'd', 'e', 'f', 'g'].map((id) => invoice(id)));
    assert.ok(Date.now() - start >= 490, `${Date.now() - start} ms`);
  });
  it('extending: a lock for each item', async () => {
    const flow = wing.createFlow({ plugins: { lock: locks() } });
    const busy = {};
    let most = 0,
      together = 0,
      atOnce = 0;
    const withdraw = async ({ account }) => {
      busy[account] = (busy[account] ?? 0) + 1;
      most = Math.max(most, busy[account]);
      together = Math.max(together, ++atOnce);
      await sleep(10);
      atOnce--;
      busy[account]--;
    };
    const { withdrawAll } = await sample(E, "flow('withdrawAll'", { flow, withdraw }, 'withdrawAll');
    await withdrawAll([{ account: 'a' }, { account: 'a' }, { account: 'b' }]);
    assert.deepEqual([most, together], [1, 2]);
  });
  it('extending: plugins with a context', async () => {
    const own = await written();
    const saved = [];
    const { importCustomer } = await sample(
      E,
      "flow('importCustomer'",
      {
        ...own,
        customerServiceLimit: own.callsPerSecond(10),
        fetchCustomer: async (id) => id,
        saveCustomer: async (customer, { context }) => context.db.push(customer),
      },
      'importCustomer',
    );
    await importCustomer('1', { context: { db: saved } });
    assert.deepEqual(saved, ['1']);
  });

  const A = 'docs/saving.md';
  it('saving: one line for DBOS, and its names', async () => {
    const names = [];
    const placeOrder = wing.flow('pay', async (_, { run }) => {
      await run(named('charge'));
      await run(named('charge'));
    });
    await sample(A, 'DBOS.runStep', {
      placeOrder,
      order: {},
      context: {},
      DBOS: {
        runStep: (work, { name }) => {
          names.push(name);
          return work();
        },
      },
    });
    assert.deepEqual(names, ['pay > charge', 'pay > charge #2']);
  });
  it('saving: waiting for days', async () => {
    const waits = [],
      reminder = spy('sendReminder');
    const { invoice } = await sample(
      A,
      'const DAY',
      { sendInvoice: spy('sendInvoice'), sendReminder: reminder, isPaid: async ({ paid }) => paid },
      'invoice',
    );
    const context = { sleep: async (...given) => void waits.push(given) };
    await invoice({ paid: true }, { context });
    await invoice({ paid: false }, { context });
    assert.deepEqual(waits[0], ['before the reminder', 259200000]);
    assert.equal(reminder.calls.length, 1);
  });

  it('coming from version 1', async () => {
    const db = { loadUser: async (id) => ({ name: `user ${id}` }), loadOrders: async () => [1, 2] };
    const now = await sample('MIGRATION.md', 'interface Services', { db }, 'text');
    assert.equal(now.text, 'user 7: 2 orders');
  });
  it('first page: set once, and two steps that differ', async () => {
    const shown = log();
    const tries = { loadCustomer: 0, sendEmail: 0 };
    const around = {
      console: shown,
      loadCustomer: named('loadCustomer', async () => {
        if (++tries.loadCustomer === 1) throw new Error('busy');
        return { email: 'jane@example.com' };
      }),
      createPdf: named('createPdf', async () => {
        await sleep(2100);
        return 'pdf';
      }), // more than the 2 seconds of the others
      sendEmail: named('sendEmail', async () => {
        tries.sendEmail++;
        throw new Error('refused');
      }),
    };
    const { sendInvoice } = await sample(
      'README.md',
      '{ timeout: 10_000 }); // needs more time',
      around,
      'sendInvoice',
    );
    await assert.rejects(sendInvoice({}), { message: 'sendInvoice > sendEmail: refused' });
    assert.deepEqual(tries, { loadCustomer: 2, sendEmail: 1 });
    assert.equal(shown.lines.length, 4);
  });
  it('first page: the example to try prints what the text shows', async () => {
    const shown = log();
    await sample('README.md', 'const loadLogo', { console: shown, sleep });
    const printed = (line) => line.replace(/\(\d+ ms\)/, '(… ms)');
    const text = readFileSync(new URL('../README.md', import.meta.url), 'utf8').match(/```\n(ok .*?)\n```/s)[1];
    assert.deepEqual(shown.lines.map(printed), text.split('\n').map(printed));
  });
  it('first page: holding a trip, and calling a flow', async () => {
    const around = (full) => ({
      signal: undefined,
      listAirlines: async () => ['a', 'slow', 'b'],
      askAirline: async (from, scope) => (from === 'slow' ? never(0, scope) : { from, price: from === 'a' ? 2 : 1 }),
      pickCheapest: (answers) =>
        answers
          .filter(({ ok }) => ok)
          .map(({ value }) => value)
          .sort((a, b) => a.price - b.price)[0],
      askHotels: async () => ({ from: 'hotel' }),
      held: new Set(),
      hold: async ({ from }) => {
        if (full && from === 'hotel') throw new Error('full');
        held.add(from);
      },
      release: async ({ from }) => void held.delete(from),
    });
    const held = new Set();
    const { offers } = await sample('README.md', "flow('findFlight'", around(false), 'offers');
    assert.deepEqual(
      offers.map(({ from }) => from),
      ['b', 'hotel'],
    );
    held.clear();
    await assert.rejects(sample('README.md', "flow('findFlight'", around(true)), /holdTrip > each > \[1\]: full/);
    assert.equal(held.size, 0);
    const signup = wing.flow('signup', async (email, { context }) => ({ email, db: context.db }));
    const { user } = await sample(
      'README.md',
      "await signup('jane@example.com'",
      { signup, db: 1, console: log() },
      'user',
    );
    assert.deepEqual(user, { email: 'jane@example.com', db: 1 });
  });
});

// Tested elsewhere: test/otel.test.ts and test/cloudflare.test.ts, because they need what such an app or platform has
const ELSEWHERE = ['hooks: openTelemetry() });', 'cloudflare(step)'];
test('every sample was run', () => {
  const left = [...all.values()]
    .flat()
    .filter((code) => !used.has(code) && !ELSEWHERE.some((part) => code.includes(part)));
  assert.deepEqual(left, []);
});
