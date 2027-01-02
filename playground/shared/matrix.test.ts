import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { renderMatrix } from './matrix.ts';
import type { PlatformReport } from './tests.ts';

describe('renderMatrix', () => {
  it('renders an empty message when given no reports', () => {
    assert.match(renderMatrix([]), /No platform reports found/);
  });

  it('orders platforms canonically and summarizes pass, known limits, skips, and unexpected failures', () => {
    const reports: PlatformReport[] = [
      {
        platform: 'AWS durable functions, their local simulator',
        results: [
          {
            id: 'crash.order.baseline',
            row: 'crash.order',
            rowLabel: 'Sequential crash recovery (order)',
            title: 'sequential order: completes without crashes',
            status: 'pass',
            expected: 'right',
            actual: 'right',
          },
          {
            id: 'crash.trip.after-ship',
            row: 'crash.trip',
            rowLabel: 'Parallel crash recovery (trip)',
            title: 'parallel trip: crash after ship',
            status: 'pass',
            expected: 'non-deterministic',
            actual: 'ends with Non-deterministic',
          },
          {
            id: 'concurrency.started-twice',
            row: 'concurrency.started-twice',
            rowLabel: 'Concurrency: same run started twice',
            title: 'same run ID started twice concurrently',
            status: 'skip',
            expected: 'right',
          },
        ],
      },
      {
        platform: 'SQLite',
        results: [
          {
            id: 'crash.order.baseline',
            row: 'crash.order',
            rowLabel: 'Sequential crash recovery (order)',
            title: 'sequential order: completes without crashes',
            status: 'pass',
            expected: 'right',
            actual: 'right',
          },
          {
            id: 'crash.trip.after-ship',
            row: 'crash.trip',
            rowLabel: 'Parallel crash recovery (trip)',
            title: 'parallel trip: crash after ship',
            status: 'pass',
            expected: 'right',
            actual: 'right',
          },
          {
            id: 'concurrency.started-twice',
            row: 'concurrency.started-twice',
            rowLabel: 'Concurrency: same run started twice',
            title: 'same run ID started twice concurrently',
            status: 'pass',
            expected: 'runs twice',
            actual: 'runs charge twice',
          },
          {
            id: 'cancel.signal-while-down',
            row: 'cancel.signal-while-down',
            rowLabel: 'Cancel: via AbortSignal while worker is down',
            title: 'cancel via AbortSignal while worker is down',
            status: 'fail',
            expected: 'right',
            actual: 'never undoes reserve, charge',
            error: 'Expected values to be strictly equal',
          },
        ],
      },
    ];

    const md = renderMatrix(reports);
    // SQLite should appear before AWS (sim)
    assert.match(md, /\| Scenario \| SQLite \| AWS \(sim\) \|/);
    assert.match(md, /\| Sequential crash recovery \(order\) \| ✅ Right \| ✅ Right \|/);
    assert.match(md, /\| Parallel crash recovery \(trip\) \| ✅ Right \| ❌ Non-deterministic \|/);
    assert.match(md, /\| Concurrency: same run started twice \| ❌ Runs twice \| ⏭️ Skipped \|/);
    assert.match(
      md,
      /\| Cancel: via AbortSignal while worker is down \| 🚨 FAIL \(never undoes reserve, charge\) \| — \|/,
    );
    assert.match(md, /<details><summary>1 unexpected failure\(s\)<\/summary>/);
    assert.match(md, /cancel\.signal-while-down/);
  });

  it('summarizes multi-test row failures with failure counts', () => {
    const reports: PlatformReport[] = [
      {
        platform: 'Restate',
        results: [
          {
            id: 'crash.order.baseline',
            row: 'crash.order',
            rowLabel: 'Sequential crash recovery (order)',
            title: 'baseline',
            status: 'pass',
            expected: 'right',
            actual: 'right',
          },
          {
            id: 'crash.order.before-ship',
            row: 'crash.order',
            rowLabel: 'Sequential crash recovery (order)',
            title: 'before ship',
            status: 'fail',
            expected: 'right',
            actual: 'stays open',
          },
        ],
      },
    ];

    const md = renderMatrix(reports);
    assert.match(md, /\| Sequential crash recovery \(order\) \| 🚨 FAIL \(1\/2\) \|/);
  });

  it('notes partial coverage when a row mixes passed and skipped tests', () => {
    const reports: PlatformReport[] = [
      {
        platform: 'DBOS',
        results: [
          {
            id: 'crash.trip.baseline',
            row: 'crash.trip',
            rowLabel: 'Parallel crash recovery (trip)',
            title: 'baseline',
            status: 'pass',
            expected: 'right',
            actual: 'right',
          },
          {
            id: 'crash.trip.before-seat',
            row: 'crash.trip',
            rowLabel: 'Parallel crash recovery (trip)',
            title: 'before seat',
            status: 'skip',
            expected: 'right',
          },
          {
            id: 'crash.trip.after-ship',
            row: 'crash.trip',
            rowLabel: 'Parallel crash recovery (trip)',
            title: 'after ship',
            status: 'pass',
            expected: 'non-deterministic (or right by luck)',
            actual: 'right',
          },
        ],
      },
    ];

    const md = renderMatrix(reports);
    assert.match(md, /\| Parallel crash recovery \(trip\) \| ❌ Non-deterministic \(or right by luck\) \(2\/3 run\) \|/);
  });
});
