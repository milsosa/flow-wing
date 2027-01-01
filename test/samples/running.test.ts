import assert from 'node:assert/strict';
import { createRunner, flow } from 'flow-wing';
import { describe, it } from 'vitest';
import { db, lines, start } from '../../docs/samples/running/runner.ts';
import { stopWith } from '../../docs/samples/running/shutdown.ts';
import { showProgress } from '../../docs/samples/running/watch.ts';

/** A flow with two steps, which waits between them until it is told to go on. */
const waiting = () => {
  let goOn = () => {};
  const promise = new Promise<void>((resolve) => (goOn = resolve));
  const placeOrder = flow('placeOrder', async (_: void, { run }) => {
    await run(function charge() {
      return promise;
    });
    await run(function ship() {});
  });
  return { placeOrder, goOn: () => goOn() };
};

describe.concurrent('docs/running.md', () => {
  it('one runner that watches and saves every run', async () => {
    await start({ id: 'o1' });
    await start({ id: 'o1' }); // as after a crash
    assert.deepEqual(db.orders, ['o1']);
    assert.ok(lines.some((line) => line.includes('placeOrder > saveOrder')));
  });

  it('joining a run, and leaving it again', async () => {
    const runner = createRunner();
    const { placeOrder, goOn } = waiting();
    const running = runner.run(placeOrder, undefined, { id: 'o1' });
    const stays: string[] = [];
    const leaves: string[] = [];
    const late: string[] = [];
    const visit = new AbortController();
    showProgress(runner, { id: 'o1' }, { signal: new AbortController().signal }, (text) => stays.push(text));
    showProgress(runner, { id: 'o1' }, visit, (text) => leaves.push(text));
    visit.abort();
    goOn();
    await running;
    showProgress(runner, { id: 'o1' }, visit, (text) => late.push(text));
    assert.deepEqual([stays, leaves, late], [['ship started', 'done'], [], ['not running']]);
  });

  it('stopping the app after the open runs have ended', async () => {
    const runner = createRunner();
    const { placeOrder, goOn } = waiting();
    const order: string[] = [];
    const running = runner.run(placeOrder).then(() => order.push('order done'));
    const exited = new Promise<void>((resolve) => {
      const exit = () => {
        order.push('exit');
        resolve();
      };
      stopWith({ once: (_, listener) => listener(), exit }, runner); // told to stop at once
    });
    goOn();
    await Promise.all([running, exited]);
    assert.deepEqual(order, ['order done', 'exit']);
  });
});
