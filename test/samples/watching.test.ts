import assert from 'node:assert/strict';
import { flow, type FlowError, type MakeFlow } from 'flow-wing';
import { describe, it } from 'vitest';
import { logInStep } from '../../docs/samples/watching/log-in-step.ts';
import { logOne, logWith } from '../../docs/samples/watching/log-to.ts';
import { trace } from '../../docs/samples/watching/open-telemetry.ts';
import { ownHook } from '../../docs/samples/watching/own-hook.ts';
import { reportTo } from '../../docs/samples/watching/report-failures.ts';
import { someSteps } from '../../docs/samples/watching/some-steps.ts';
import { recorder, spy } from './helpers.ts';

/** An order whose card is declined. */
const ordering = (makeFlow: MakeFlow) =>
  makeFlow('placeOrder', async (order: number, { run }) => {
    await run(function reserveStock() {}, order);
    await run(function chargeCard() {
      throw new Error('declined');
    }, order);
  });
const placeOrder = ordering(flow);
const outer = flow('outer', (order: number, { run }) => run(placeOrder, order));

describe.concurrent('docs/watching.md', () => {
  it('logTo, for all flows and for one run', async () => {
    const all = recorder();
    await assert.rejects(ordering(logWith(all))(1));
    assert.equal(all.lines.length, 3);
    const one = recorder();
    await assert.rejects(logOne(placeOrder, 1, one));
    assert.equal(one.lines.length, 3);
  });

  it('a hook of your own', async () => {
    const shown = recorder();
    await assert.rejects(ownHook(placeOrder, 1, shown));
    assert.match(shown.lines[1] ?? '', /^failed step placeOrder > chargeCard [\d.]+$/);
  });

  it('each failed run is reported once', async () => {
    const captureException = spy<[error: unknown], void>(() => {});
    await assert.rejects(outer(1, { hooks: reportTo({ captureException }) }));
    const paths = captureException.calls.map(([error]) => (error as FlowError).path);
    assert.deepEqual(paths, [['outer', 'placeOrder', 'chargeCard']]);
  });

  it('hooks for some steps', async () => {
    const alerts: string[] = [];
    const depths = new Set<number>();
    const hooks = someSteps({
      console: recorder(),
      alertOnDecline: ({ name }) => void alerts.push(name),
      openTelemetry: () => ({ onStart: ({ path }) => void depths.add(path.length) }),
    });
    await assert.rejects(outer(1, { hooks }));
    assert.deepEqual(alerts, ['chargeCard']);
    assert.deepEqual([...depths], [1, 2]);
  });

  it('logging inside a step, next to hooks', async () => {
    const info = spy<[data: object, text: string], void>(() => {});
    const shown = recorder();
    await logInStep({ id: 1 }, { bank: { charge: async () => ({ code: 7 }) }, log: { info } }, shown);
    assert.deepEqual(info.calls, [[{ orderId: 1, bankCode: 7 }, 'charged']]);
    assert.equal(shown.lines.length, 2);
  });

  // What it records is tested in test/otel.test.ts
  it('OpenTelemetry', async () => {
    await assert.rejects(trace(placeOrder, 1), /declined/);
  });
});
