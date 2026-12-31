import { context, metrics, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { InMemorySpanExporter, SamplingDecision, SimpleSpanProcessor, TracerProvider } from '@opentelemetry/sdk-trace';
import type { Sampler } from '@opentelemetry/sdk-trace';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
  MeterProvider,
  PeriodicExportingMetricReader,
} from '@opentelemetry/sdk-metrics';
import { afterEach, expect, it } from 'vitest';
import { all, asResult, each, flow, withUndo } from '../src/index.ts';
import type { StepInfo } from '../src/index.ts';
import { openTelemetry } from '../src/otel.ts';
import { sleep } from './helpers.ts';

class Refused extends Error {}

// The real OpenTelemetry SDK, keeping the spans in memory instead of sending them.
const exporter = new InMemorySpanExporter();
const provider = new TracerProvider({ spanProcessors: [new SimpleSpanProcessor({ exporter })] });
trace.setGlobalTracerProvider(provider);
context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
const tracer = trace.getTracer('test');
afterEach(() => exporter.reset());

/** The spans of each trace as indented names, in the order they started. */
function traces() {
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
  const both = all({ a: query, b: query });
  const f = flow('f', async (_, { run }) => {
    await run(load, undefined, { retry: { attempts: 2, delay: 5 } });
    return run(both, undefined);
  });
  await tracer.startActiveSpan('GET /', async (span) => {
    await f(undefined, { hooks: openTelemetry() });
    span.end();
  });
  expect(traces()).toEqual({
    count: 1,
    lines: [
      'GET /',
      '  f',
      '    load',
      '      SELECT',
      '      SELECT',
      '    all',
      '      a',
      '        SELECT',
      '      b',
      '        SELECT',
    ],
  });
});

it('traces the undos of a failed flow, and why it failed', async () => {
  const charge = () => Promise.reject(new Refused('card declined'));
  const f = flow('order')
    .also(
      'reserve',
      withUndo(
        () => {},
        () => {},
      ),
    )
    .also(
      'charge',
      withUndo(charge, () => {}),
    );
  await f(undefined, { hooks: openTelemetry() }).catch(() => {});
  expect(traces().lines).toEqual([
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
  const f = flow<number>('f')
    .also('wait', (ms) => sleep(ms))
    .pipe(
      'inner',
      flow<number>('inner').pipe('last', () => {}),
    );
  await Promise.all(Array.from({ length: 20 }, (_, i) => f(i % 5, { hooks })));
  const { count, lines } = traces();
  expect(count).toBe(20);
  expect(lines.join('\n')).toBe(Array(20).fill('f\n  wait\n  inner\n    last').join('\n'));
});

it('marks a step as failed when `asResult` handled its failure', async () => {
  const boom = () => Promise.reject(new Refused('no answer'));
  const f = flow('f').also('news', asResult(boom)).pipe('ads', asResult(boom));
  await f(undefined, { hooks: openTelemetry() });
  expect(traces().lines).toEqual(['f', '  news (failed)', '  ads (failed)']);
  const news = exporter.getFinishedSpans().find(({ name }) => name === 'news');
  expect(news?.attributes).toMatchObject({ 'error.type': 'Refused', 'flow.handled': true });
});

it('does not mark a cancelled step as failed', async () => {
  const boom = () => Promise.reject(new Refused('no answer'));
  const f = flow('f').pipe(all({ boom, healthy: () => sleep(10_000) }));
  await f(undefined, { hooks: openTelemetry() }).catch(() => {});
  expect(traces().lines).toEqual(['f (failed)', '  all (failed)', '    boom (failed)', '    healthy']);
  const healthy = exporter.getFinishedSpans().find(({ name }) => name === 'healthy');
  expect(healthy?.attributes).toEqual({
    'flow.step': 'f > all > healthy',
    'flow.kind': 'step',
    'flow.cancelled': true,
  });
});

it('can name spans differently, and leave steps out without breaking the nesting', async () => {
  const f = flow('f').also(
    'outer',
    flow('g').also(
      'noise',
      flow('h').also('inner', () => {}),
    ),
  );
  const spanName = ({ name, path }: StepInfo) => `${path.length} ${name}`;
  await f(undefined, { hooks: { ...openTelemetry({ spanName }), when: ({ name }) => name !== 'noise' } });
  expect(traces()).toEqual({ count: 1, lines: ['1 f', '  2 outer', '    4 inner'] });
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
  const f = flow('f')
    .also('noise', () => {})
    .also('charge', () => {});
  await f(undefined, { hooks: openTelemetry() });
  trace.disable();
  trace.setGlobalTracerProvider(provider);
  expect(traces().lines).toEqual(['f', '  charge']);
});

it('measures every step: how often it runs, fails or is cancelled, and how long it takes', async () => {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = new MeterProvider({ readers: [new PeriodicExportingMetricReader({ exporter })] });
  metrics.setGlobalMeterProvider(provider);
  const check = (item: number) => {
    if (item === 3) throw new TypeError('no');
  };
  const f = flow<number[]>('f').pipe(each(check));
  await f([1, 2], { hooks: openTelemetry() });
  await f([3], { hooks: openTelemetry() }).catch(() => {});
  await f([1], { hooks: openTelemetry(), signal: AbortSignal.abort() }).catch(() => {});
  await provider.forceFlush();

  const [metric] = exporter.getMetrics()[0]?.scopeMetrics[0]?.metrics ?? [];
  expect(metric?.descriptor).toMatchObject({ name: 'flow.step.duration', unit: 's' });
  const step = (path: string) => ({ 'flow.step': path, 'flow.kind': 'step' });
  expect(metric?.dataPoints.map(({ attributes, value }) => [attributes, (value as { count: number }).count])).toEqual([
    [step('f > each > []'), 2],
    [step('f > each'), 1],
    [step('f'), 1],
    [{ ...step('f > each > []'), 'error.type': 'TypeError' }, 1],
    [{ ...step('f > each'), 'error.type': 'TypeError' }, 1],
    [{ ...step('f'), 'error.type': 'TypeError' }, 1],
    [{ ...step('f'), 'flow.cancelled': true }, 1],
  ]);
});
