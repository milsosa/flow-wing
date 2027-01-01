import assert from 'node:assert/strict';
import { describe, it } from 'vitest';
import * as wing from '../../src/index.ts';
import { log, named, samplesOf } from './helpers.js';

const { sample, testThatAllRan } = samplesOf('docs/watching.md');

describe.concurrent('docs/watching.md', { timeout: 20_000 }, () => {
  const shop = (flow = wing.flow) =>
    flow('placeOrder', async (_, { run }) => {
      await run(named('reserveStock'));
      await run(
        named('chargeCard', async () => {
          throw new Error('declined');
        }),
      );
    });
  it('logTo, for all flows and for one run', async () => {
    const shown = log();
    await assert.rejects(
      sample('createFlow({ hooks: logTo(console) })', { console: shown, placeOrder: shop(), order: {} }),
    );
    assert.equal(shown.lines.length, 3);
    const { flow } = await sample(
      'createFlow({ hooks: logTo(console) })',
      { console: shown, placeOrder: async () => {}, order: {} },
      'flow',
    );
    await assert.rejects(shop(flow)());
    assert.equal(shown.lines.length, 6);
  });
  it('a hook of your own', async () => {
    const shown = log();
    await assert.rejects(sample('const log: Hooks', { console: shown, placeOrder: shop(), order: {} }));
    assert.match(shown.lines[1], /^failed step placeOrder > chargeCard [\d.]+$/);
  });
  it('each failed run is reported once', async () => {
    const reported = [];
    const { sentry } = await sample(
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
  it('hooks for some steps', async () => {
    const alerts = [],
      depths = new Set(),
      shown = log();
    const { hooks } = await sample(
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
  it('logging inside a step, next to hooks', async () => {
    const info = [];
    const context = { bank: { charge: async () => ({ code: 7 }) }, log: { info: (...line) => info.push(line) } };
    const { chargeCard } = await sample(
      'const chargeCard = async',
      { console: log(), context, order: {}, openTelemetry: () => ({}), placeOrder: async () => {} },
      'chargeCard',
    );
    await wing.flow('f', (_, { run }) => run(chargeCard, { id: 1 }))(undefined, { context });
    assert.deepEqual(info, [[{ orderId: 1, bankCode: 7 }, 'charged']]);
  });
});

// Tested in test/otel.test.ts, because it needs OpenTelemetry
testThatAllRan(['hooks: openTelemetry() });']);
