import { callStep } from '../internal/run-step.ts';
import { wrapStep } from '../internal/wrap-step.ts';
import type { Step } from '../types/step.ts';

/**
 * Gives a step a name of its own in errors, hooks and saved runs, instead of the name of its function. For functions without one, and
 * for builds that are minified, which changes the names of functions.
 * @example const loadUser = named('loadUser', async (id: string) => db.users.get(id))
 */
export const named = <In, Out, Context>(
  name: string,
  step: Step<In, Out, Context>,
): Step<In, Promise<Awaited<Out>>, Context> =>
  wrapStep<In, Out, Context>(step, (input, scope, call) => callStep(step, input, scope, call), name);
