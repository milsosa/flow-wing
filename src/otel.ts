import { context, SpanStatusCode, trace } from '@opentelemetry/api';
import type { Span, Tracer } from '@opentelemetry/api';
import { callInside } from './run.ts';
import type { Hooks, StepInfo } from './run.ts';

/**
 * Hooks that report every step as an OpenTelemetry span, nested like the steps are. Whatever a step calls, such as an
 * instrumented `fetch`, becomes a child of its span. Inputs and outputs are not recorded, because they may be private.
 * @example await placeOrder(order, { hooks: traceSteps() })
 */
export function traceSteps(tracer: Tracer = trace.getTracer('flow-wing')): Hooks {
  const spans = new WeakMap<StepInfo, Span>();

  return {
    onStart: (step) => {
      const attributes = { 'flow.path': step.path.join(' > '), 'flow.kind': step.kind };
      spans.set(step, tracer.startSpan(step.path.at(-1) ?? 'flow', { attributes }));
    },
    [callInside]: (step, call) => {
      const span = spans.get(step);
      return span ? context.with(trace.setSpan(context.active(), span), call) : call();
    },
    onEnd: (step, result) => {
      const span = spans.get(step);
      if (!result.ok) {
        const { cause, message } = result.error;
        span?.setAttribute('error.type', cause instanceof Error ? cause.name : typeof cause);
        span?.setStatus({ code: SpanStatusCode.ERROR, message });
      }
      span?.end();
    },
  };
}
