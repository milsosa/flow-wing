import type { StepInfo } from './hooks.ts';

/**
 * Decides how each step is run. This is for extensions that need more than watching, such as durable flows, which return a
 * saved output instead of running a step again. A run has one engine at most, so there is no order of engines to think about.
 *
 * `execute` runs the step and tells the hooks. Without it, the step doesn't run and the hooks aren't told.
 * Steps that call other steps, such as flows, go through the engine too.
 * @example const plain: Engine = { run: (step, execute) => execute() };
 */
export interface Engine {
  readonly run: (step: StepInfo, execute: () => Promise<unknown>) => Promise<unknown>;
}
