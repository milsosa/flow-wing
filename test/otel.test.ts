import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { TracerProvider, InMemorySpanExporter, SimpleSpanProcessor } from '@opentelemetry/sdk-trace';
import { afterEach, expect, it } from 'vitest';
import { onOrderPlaced } from '../examples/orders/order.ts';
import { InMemory, Refused } from '../examples/orders/services.ts';
import { all, flow, retry } from '../src/index.ts';
import { traceSteps } from '../src/otel.ts';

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
    .do(retry(load, { attempts: 2, delay: 5 }))
    .pipe('both', all({ a: query, b: query }));
  await tracer.startActiveSpan('GET /', async (span) => {
    await f(undefined, { hooks: traceSteps() });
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
  await onOrderPlaced({ id: '1' }, { context: { ...services, worker: 'w' }, hooks: traceSteps() });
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
  expect(charge?.attributes).toMatchObject({ 'error.type': 'Error', 'flow.kind': 'step' });
});

it('keeps orders that run at the same time apart, with the same hooks', async () => {
  const hooks = traceSteps();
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
