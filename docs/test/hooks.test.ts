import assert from 'node:assert/strict';
import { flow, type FlowError, type Journal } from '@flow-wing/core';
import { describe, it } from 'vitest';
import { logInStep } from '../samples/hooks/log-in-step.ts';
import { logWith } from '../samples/hooks/log-to.ts';
import { measureWith } from '../samples/hooks/measure.ts';
import { trace } from '../samples/hooks/open-telemetry.ts';
import { ownHook } from '../samples/hooks/own-hook.ts';
import { reportTo } from '../samples/hooks/report-failures.ts';
import { someSteps } from '../samples/hooks/some-steps.ts';
import { recorder, spy } from './helpers.ts';

/** An order whose card is declined. */
const placeOrder = flow('placeOrder', async (order: number, { run }) => {
  await run(function reserveStock() {}, order);
  await run(function chargeCard() {
    throw new Error('declined');
  }, order);
});
const outer = flow('outer', (order: number, { run }) => run(placeOrder, order));

describe.concurrent('docs/hooks.md', () => {
  it('logTo, for all runs and for one run', async () => {
    const console = recorder();
    const traced: string[] = [];
    const openTelemetry = () => ({ onEnd: ({ name }: { name: string }) => void traced.push(name) });
    await assert.rejects(logWith(placeOrder, 1, { console, openTelemetry }));
    assert.equal(console.lines.length, 3);
    assert.deepEqual(traced, ['reserveStock', 'chargeCard', 'placeOrder']);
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

  it('a failure that the journal gave back is only reported for the flow', async () => {
    const saved = new Map<string, unknown>();
    const journal: Journal = {
      id: 'order-1',
      async record({ name }, work) {
        if (!saved.has(name)) saved.set(name, await work());
        return saved.get(name);
      },
    };
    const failed: string[] = [];
    const run = () => placeOrder(1, { journal, hooks: { onFail: ({ name }) => void failed.push(name) } });
    await assert.rejects(run());
    await assert.rejects(run()); // as after a crash
    assert.deepEqual(failed, ['chargeCard', 'placeOrder', 'placeOrder']);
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
    await logInStep({ id: 1 }, { payments: { charge: async () => ({ code: 7 }) }, log: { info } }, shown);
    assert.deepEqual(info.calls, [[{ orderId: 1, paymentCode: 7 }, 'charged']]);
    assert.equal(shown.lines.length, 2);
  });

  it('measuring steps with prom-client', async () => {
    const observed: unknown[] = [];
    const measure = measureWith(
      class {
        observe = (labels: object, seconds: number) => void observed.push([labels, seconds < 1]);
      },
    );
    await assert.rejects(placeOrder(1, { hooks: measure }));
    assert.deepEqual(observed, [
      [{ step: 'placeOrder.reserveStock', ok: 'true' }, true],
      [{ step: 'placeOrder.chargeCard', ok: 'false' }, true],
      [{ step: 'placeOrder', ok: 'false' }, true],
    ]);
  });

  // What it records is tested in packages/otel/test/otel.test.ts
  it('OpenTelemetry', async () => {
    await assert.rejects(trace(placeOrder, 1), /declined/);
  });
});
