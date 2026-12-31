import type { FlowError } from '../errors.ts';

/**
 * Called when a step starts and ends, for logs, metrics and tracing. Hooks only watch: they can't change or delay a step.
 * Both get the same `step` object. A hook that throws doesn't fail the step: it's reported as an uncaught exception.
 * @example
 * const log: Hooks = {
 *   onEnd: ({ path }, { ok, ms }) => console.log(ok ? 'ok' : 'failed', path.join(' > '), ms),
 * };
 */
export interface Hooks {
  /** Which steps to tell these hooks about. Every step, by default. */
  readonly when?: (step: StepInfo) => boolean;
  readonly onStart?: (step: StepInfo) => void;
  readonly onEnd?: (step: StepInfo, result: StepResult) => void;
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
