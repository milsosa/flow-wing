import type { FlowError } from '../errors.ts';

/**
 * Called when a step starts and ends, for logs, metrics and tracing. Hooks only watch: they can't change or delay a step.
 * You can give them to all runs or to one run. All of them get the same `step` object. A hook that fails doesn't fail the step: its error goes to `console.error`.
 * @example
 * const log: Hook = {
 *   onEnd: ({ path }, { ok, ms }) => console.log(ok ? 'ok' : 'failed', path.join(' > '), ms),
 * };
 */
export interface Hook {
  /** Which steps to tell these hooks about. Every step, by default. */
  readonly when?: (step: StepInfo) => boolean;
  readonly onStart?: (step: StepInfo) => void;
  /** Called when a try failed and the step will be tried again, before the wait. `onEnd` tells how the last try ended. */
  readonly onRetry?: (step: StepInfo, retry: StepRetry) => void;
  readonly onEnd?: (step: StepInfo, result: StepResult) => void;
  /** Called instead of `onStart` and `onEnd` when a step doesn't run, because the journal gave back how it ended before a crash. */
  readonly onReplay?: (step: StepInfo, result: StepReplay) => void;
  /**
   * Called after `onEnd` when a step failed for good: after its last try, and not when it was cancelled or `asResult` handled
   * it. The flows around it fail too, so `when` can pick the outermost one, to report each failed run once.
   * @example { when: ({ isOutermostFlow }) => isOutermostFlow, onFail: (_, error) => Sentry.captureException(error) }
   */
  readonly onFail?: (step: StepInfo, error: FlowError) => void;
  /**
   * Makes something active while the step runs, such as a trace span in an `AsyncLocalStorage`. It has to call `call`.
   * @example runInside: (step, call) => storage.run(step.name, call)
   */
  readonly runInside?: (step: StepInfo, call: () => void) => void;
}

/** The step that hooks are told about. */
export interface StepInfo {
  /** The last part of `path`, such as `chargeCard`. */
  readonly name: string;
  readonly path: readonly string[];
  /** `undo` when the step is undoing another one. */
  readonly kind: 'step' | 'undo';
  /** Whether this is the flow that started the run, and not a step of another flow. It starts first and ends last. */
  readonly isOutermostFlow: boolean;
  /** The id of the run. */
  readonly id: string;
  /** Tells apart two calls of the same step in one run, which have the same path. */
  readonly idempotencyKey: string;
  readonly input: unknown;
  /** Aborted when the step is cancelled, which tells that apart from a failure of its own. */
  readonly signal: AbortSignal;
}

/** How a step ended, and how long it took in milliseconds. */
export type StepResult = { readonly ms: number } & (
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly error: FlowError;
      /** `asResult` turned this failure into a value, so the flow carries on. */
      readonly handled: boolean;
    }
);

/** Why a step is tried again. */
export interface StepRetry {
  readonly error: FlowError;
  /** How many tries have failed so far. */
  readonly failures: number;
  /** How many milliseconds the step waits before the next try. */
  readonly delay: number;
}

/** How a step ended before the crash. */
export type StepReplay =
  | { readonly ok: true; readonly value: unknown }
  | { readonly ok: false; readonly error: FlowError };
