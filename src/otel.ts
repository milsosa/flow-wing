import { context, metrics, SpanStatusCode, trace } from '@opentelemetry/api';
import type { Attributes, Span } from '@opentelemetry/api';
import { handledError } from './internal/handled.ts';
import type { FlowError } from './errors.ts';
import type { Hooks, StepInfo, StepResult } from './types/hooks.ts';

/** The buckets that OpenTelemetry recommends for the duration of HTTP requests, in seconds. */
const buckets = [0.005, 0.01, 0.025, 0.05, 0.075, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10];

export interface TelemetryOptions {
  /** Names the span of a step. By default it has the name of the step. */
  readonly spanName?: (step: StepInfo) => string;
}

/**
 * Hooks that report every step to OpenTelemetry, the way an API endpoint is.
 * - Traces: a span for each step, nested like the steps are. What a step calls, such as an instrumented `fetch`, becomes a
 *   child of its span.
 * - Metrics: `flow.step.duration`, a histogram in seconds. It also counts the calls, and the failures by `error.type`.
 *
 * A failure that `settle` turned into a value counts as one too, with `flow.handled` set to `true`.
 * A cancelled step doesn't count as a failure. It has `flow.cancelled` set to `true`.
 * Sampling is up to your OpenTelemetry setup. Inputs and outputs are not recorded, because they may be private.
 * @example await placeOrder(order, { hooks: openTelemetry() })
 */
export function openTelemetry({ spanName = ({ name }) => name }: TelemetryOptions = {}): Hooks {
  const tracer = trace.getTracer('flow-wing');
  const duration = metrics.getMeter('flow-wing').createHistogram('flow.step.duration', {
    description: 'How long a step of a flow took',
    unit: 's',
    advice: { explicitBucketBoundaries: buckets },
  });
  const spans = new WeakMap<StepInfo, Span>();

  return {
    onStart: (step) => {
      spans.set(step, tracer.startSpan(spanName(step), { attributes: describe(step) }));
    },
    runInside: (step, call) => {
      const span = spans.get(step);
      return span ? context.with(trace.setSpan(context.active(), span), call) : call();
    },
    onEnd: (step, result) => {
      const span = spans.get(step);
      const { attributes, failure } = describeEnd(step, result);
      duration.record(result.ms / 1000, attributes);
      span?.setAttributes(attributes);
      if (failure) span?.setStatus({ code: SpanStatusCode.ERROR, message: failure.message });
      span?.end();
    },
  };
}

/** A cancelled step has no failure. */
function describeEnd(step: StepInfo, result: StepResult): { attributes: Attributes; failure?: FlowError } {
  const attributes = describe(step);
  if (!result.ok && step.signal.aborted) return { attributes: { ...attributes, 'flow.cancelled': true } };
  const failure = result.ok ? handledError(result.value, step.path) : result.error;
  if (!failure) return { attributes };
  if (result.ok) attributes['flow.handled'] = true;
  return { attributes: { ...attributes, 'error.type': nameOf(failure.cause) }, failure };
}

/** Items of `each` share one name, `each > []`, or every index would become a metric of its own. */
const describe = ({ path, kind }: StepInfo): Attributes => ({
  'flow.step': path.join(' > ').replace(/\[\d+\]/g, '[]'),
  'flow.kind': kind,
});

/** Classes that extend `Error` are called "Error" too, unless they set `name`. The class says more. */
function nameOf(cause: unknown): string {
  if (!(cause instanceof Error)) return typeof cause;
  return cause.name === 'Error' ? cause.constructor.name : cause.name;
}
