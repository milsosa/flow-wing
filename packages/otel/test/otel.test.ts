import { context, metrics, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { InMemorySpanExporter, SamplingDecision, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { Histogram } from '@opentelemetry/sdk-metrics';
import type { Sampler } from '@opentelemetry/sdk-trace';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterEach, expect, it, vi } from 'vitest';
import { asResult, each, flow, withUndo } from '@flow-wing/core';
import type { StepInfo } from '@flow-wing/core';
import { openTelemetry } from '../src/index.ts';
import { boom, failure, sleep } from '../../core/test/helpers.ts';

class Refused extends Error {}

// The real OpenTelemetry SDK, keeping the spans in memory instead of sending them.
const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
trace.setGlobalTracerProvider(provider);
context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
const tracer = trace.getTracer('test');
afterEach(() => exporter.reset());

/** The spans of each trace as indented names, in the order they started. */
function printTraces() {
  const spans = exporter.getFinishedSpans();
  const print = (parentId: string | undefined, depth: number): string[] =>
    spans
      .filter((span) => span.parentSpanContext?.spanId === parentId)
      .sort((a, b) => a.startTime[0] - b.startTime[0] || a.startTime[1] - b.startTime[1])
      .flatMap((span) => [
        '  '.repeat(depth) + span.name + (span.status.code === SpanStatusCode.ERROR ? ' (failed)' : ''),
        ...print(span.spanContext().spanId, depth + 1),
      ]);
  return { count: new Set(spans.map((span) => span.spanContext().traceId)).size, lines: print(undefined, 0) };
}

it('nests spans like the steps, and what a step calls inside its span', async () => {
  let calls = 0;
  const query = async () => tracer.startSpan('SELECT').end(); // what an instrumented database client does
  const load = async () => {
    await query();
    if (++calls === 1) throw new Error('try again');
  };
  const both = flow('both', (_, { run }) => Promise.all([run(query), run(query)]));
  const f = flow('f', async (_, { run }) => {
    await run(load, undefined, { retry: { attempts: 2, delay: 5 } });
    await run(both);
  });
  await tracer.startActiveSpan('GET /', async (span) => {
    await f(undefined, { hooks: openTelemetry() });
    span.end();
  });
  expect(printTraces()).toEqual({
    count: 1,
    lines: [
      'GET /',
      '  f',
      '    load',
      '      SELECT',
      '      SELECT',
      '    both',
      '      query',
      '        SELECT',
      '      query',
      '        SELECT',
    ],
  });
});

it('traces the undos of a failed flow, and why it failed', async () => {
  const reserve = withUndo(
    function reserve() {},
    () => {},
  );
  const charge = withUndo(
    function charge() {
      throw new Refused('card declined');
    },
    () => {},
  );
  const f = flow('order', async (_, { run }) => {
    await run(reserve);
    await run(charge);
  });
  await f(undefined, { hooks: openTelemetry() }).catch(() => {});
  expect(printTraces().lines).toEqual([
    'order (failed)',
    '  reserve',
    '  charge (failed)',
    '  undo charge',
    '  undo reserve',
  ]);
  const span = exporter.getFinishedSpans().find(({ name }) => name === 'charge');
  expect(span?.status.message).toBe('order > charge: card declined');
  expect(span?.attributes).toMatchObject({ 'error.type': 'Refused', 'flow.kind': 'step' });
});

it('keeps runs apart that happen at the same time, with the same hooks', async () => {
  const hooks = openTelemetry();
  const last = () => {};
  const inner = flow('inner', (_, { run }) => run(last));
  const f = flow('f', async (ms: number, { run }) => {
    await run(sleep, ms);
    await run(inner);
  });
  await Promise.all(Array.from({ length: 20 }, (_, i) => f(i % 5, { hooks })));
  const { count, lines } = printTraces();
  expect(count).toBe(20);
  expect(lines.join('\n')).toBe(Array(20).fill('f\n  sleep\n  inner\n    last').join('\n'));
});

it('marks a step as failed when `asResult` handled its failure', async () => {
  const news = () => Promise.reject(new Refused('no answer'));
  const f = flow('f', (_, { run }) => run(asResult(news)));
  await f(undefined, { hooks: openTelemetry() });
  expect(printTraces().lines).toEqual(['f', '  news (failed)']);
  const span = exporter.getFinishedSpans().find(({ name }) => name === 'news');
  expect(span?.attributes).toMatchObject({ 'error.type': 'Refused', 'flow.handled': true });
});

it('does not mark a cancelled step as failed', async () => {
  const boom = () => Promise.reject(new Refused('no answer'));
  const healthy = () => sleep(10_000);
  const f = flow('f', (_, { run }) => Promise.all([run(boom), run(healthy)]));
  await f(undefined, { hooks: openTelemetry() }).catch(() => {});
  expect(printTraces().lines).toEqual(['f (failed)', '  boom (failed)', '  healthy']);
  const span = exporter.getFinishedSpans().find(({ name }) => name === 'healthy');
  expect(span?.attributes).toEqual({
    'flow.step': 'f > healthy',
    'flow.kind': 'step',
    'flow.cancelled': true,
  });
});

it('says what kind of failure it was', async () => {
  class Coded extends Error {
    override name = 'ECONNRESET';
  }
  const kinds = [new Error('a'), new Refused('b'), new Coded('c'), 'text'];
  const fail = (error: unknown) => Promise.reject(error);
  await flow('f', (_, { run }) => run(each(asResult(fail), { concurrency: 1 }), kinds))(undefined, {
    hooks: openTelemetry(),
  });
  const types = exporter.getFinishedSpans().map(({ attributes, instrumentationScope }) => {
    expect(instrumentationScope.name).toBe('flow-wing');
    return attributes['error.type'];
  });
  expect(types).toEqual(['Error', 'Refused', 'ECONNRESET', 'string', undefined, undefined]);
});

it('can name spans differently, and leave steps out without breaking the nesting', async () => {
  const inner = () => {};
  const noise = flow('noise', (_, { run }) => run(inner));
  const outer = flow('outer', (_, { run }) => run(noise));
  const f = flow('f', (_, { run }) => run(outer));
  const spanName = ({ name, path }: StepInfo) => `${path.length} ${name}`;
  await f(undefined, { hooks: { ...openTelemetry({ spanName }), when: ({ name }) => name !== 'noise' } });
  expect(printTraces()).toEqual({ count: 1, lines: ['1 f', '  2 outer', '    4 inner'] });
});

it('leaves sampling to OpenTelemetry, which can decide by step', async () => {
  const { NOT_RECORD, RECORD_AND_SAMPLED } = SamplingDecision;
  const sampler: Sampler = {
    shouldSample: (_context, _traceId, _name, _kind, attributes) => ({
      decision: attributes['flow.step'] === 'f > noise' ? NOT_RECORD : RECORD_AND_SAMPLED,
    }),
  };
  trace.disable();
  trace.setGlobalTracerProvider(
    new TracerProvider({ sampler, spanProcessors: [new SimpleSpanProcessor({ exporter })] }),
  );
  const noise = () => {};
  const charge = () => {};
  const f = flow('f', (_, { run }) => Promise.all([run(noise), run(charge)]));
  await f(undefined, { hooks: openTelemetry() });
  trace.disable();
  trace.setGlobalTracerProvider(provider);
  expect(printTraces().lines).toEqual(['f', '  charge']);
});

it('measures every step: how often it runs, fails or is cancelled, and how long it takes', async () => {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = new MeterProvider({ readers: [new PeriodicExportingMetricReader({ exporter })] });
  metrics.setGlobalMeterProvider(provider);
  const check = async (item: number) => {
    await sleep(5);
    if (item === 3) throw new TypeError('no');
  };
  const f = flow('f', (list: number[], { run }) => run(each(check), list));
  await f(Array(11).fill(1), { hooks: openTelemetry() });
  await f([3], { hooks: openTelemetry() }).catch(() => {});
  await f([1], { hooks: openTelemetry(), signal: AbortSignal.abort() }).catch(() => {});
  await provider.forceFlush();

  const [{ scope, metrics: [metric] } = expect.fail()] = exporter.getMetrics()[0]?.scopeMetrics ?? [];
  expect(scope.name).toBe('flow-wing');
  expect(metric?.descriptor).toMatchObject({
    name: 'flow.step.duration',
    unit: 's',
    description: 'How long a step of a flow took',
  });
  const [first] = (metric?.dataPoints ?? []).map(({ value }) => value as Histogram);
  expect(first?.sum).toBeGreaterThan(0.005);
  expect(first?.sum).toBeLessThan(5);
  expect(first?.buckets.boundaries[0]).toBe(0.005);
  const step = (path: string) => ({ 'flow.step': path, 'flow.kind': 'step' });
  expect(metric?.dataPoints.map(({ attributes, value }) => [attributes, (value as Histogram).count])).toEqual([
    [step('f > each > []'), 11],
    [step('f > each'), 1],
    [step('f'), 1],
    [{ ...step('f > each > []'), 'error.type': 'TypeError' }, 1],
    [{ ...step('f > each'), 'error.type': 'TypeError' }, 1],
    [{ ...step('f'), 'error.type': 'TypeError' }, 1],
    [{ ...step('f'), 'flow.cancelled': true }, 1],
  ]);
});

it('logs only the one error if `spanName` throws, and the step works as before', async () => {
  const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
  const hooks = openTelemetry({ spanName: boom });
  expect(await flow('named', () => 1)(undefined, { hooks })).toBe(1);
  expect(logged).toHaveBeenCalledTimes(1);
  await failure(flow('named', () => Promise.reject('sold out'))(undefined, { hooks }));
  expect(logged).toHaveBeenCalledTimes(2);
  expect(logged).toHaveBeenLastCalledWith('A hook failed:', new Error('boom'));
  logged.mockRestore();
});
