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
import { onOrderPlaced } from '../examples/orders/order.ts';
import { InMemory, Refused } from '../examples/orders/services.ts';
import { all, each, flow, retry, settle } from '../src/index.ts';
import type { StepInfo } from '../src/index.ts';
import { openTelemetry } from '../src/otel.ts';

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
  const f = flow('f')
    .also(retry(load, { attempts: 2, delay: 5 }))
    .pipe('both', all({ a: query, b: query }));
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
      '    both',
      '      a',
      '        SELECT',
      '      b',
      '        SELECT',
    ],
  });
});

it('traces a cancelled order, undos included', async () => {
  const services = new InMemory();
  services.bank.charge = () => Promise.reject(new Refused('card declined'));
  await onOrderPlaced({ id: '1' }, { context: { ...services, worker: 'w' }, hooks: openTelemetry() });
  expect(traces().lines).toEqual([
    'onOrderPlaced',
    '  claim',
    '  decide',
    '    place (failed)',
    '      startOrder',
    '      reserveStock',
    '      chargeCard (failed)',
    '    undo place',
    '      cancelOrder',
    '      cancelParcel',
    '      refundCard',
    '      releaseStock',
    '  save',
    '  publish',
  ]);
  const charge = exporter.getFinishedSpans().find(({ name }) => name === 'chargeCard');
  expect(charge?.status.message).toBe('onOrderPlaced > decide > place > chargeCard: card declined');
  expect(charge?.attributes).toMatchObject({ 'error.type': 'Refused', 'flow.kind': 'step' });
});

it('keeps orders that run at the same time apart, with the same hooks', async () => {
  const hooks = openTelemetry();
  const services = new InMemory();
  const handle = (id: string) => onOrderPlaced({ id }, { context: { ...services, worker: id }, hooks });
  await Promise.all(Array.from({ length: 20 }, (_, i) => handle(String(i))));
  const { count, lines } = traces();
  expect(count).toBe(20);
  expect(
    new Set(
      lines
        .join('\n')
        .split('\nonOrderPlaced')
        .map((order) => order.replace('onOrderPlaced', '')),
    ).size,
  ).toBe(1);
});

it('marks a step as failed when `settle` handled its failure', async () => {
  const boom = () => Promise.reject(new Refused('no answer'));
  const f = flow('f').also('news', settle(boom)).pipe('ads', settle(boom));
  await f(undefined, { hooks: openTelemetry() });
  expect(traces().lines).toEqual(['f', '  news (failed)', '  ads (failed)']);
  const news = exporter.getFinishedSpans().find(({ name }) => name === 'news');
  expect(news?.attributes).toMatchObject({ 'error.type': 'Refused', 'flow.handled': true });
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

it('measures every step: how often it runs, how often it fails, and how long it takes', async () => {
  const exporter = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const provider = new MeterProvider({ readers: [new PeriodicExportingMetricReader({ exporter })] });
  metrics.setGlobalMeterProvider(provider);
  const check = (item: number) => {
    if (item === 3) throw new TypeError('no');
  };
  const f = flow<number[]>('f').pipe(each(check));
  await f([1, 2], { hooks: openTelemetry() });
  await f([3], { hooks: openTelemetry() }).catch(() => {});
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
  ]);
});
