import type { Scope, Step } from '../types/step.ts';
import { ownSettings, ownSettingsOf } from './group.ts';
import { stepNameIn } from './journal.ts';
import type { StepCall } from './run-step.ts';

const runWrapper = Symbol('runWrapper');
type Wrapper<In, Out, Context> = (input: In, scope: Scope<Context>, call: StepCall) => Promise<Awaited<Out>>;

/** A step that does something around another one, such as `withUndo`, but isn't a step of its own in paths and hooks. */
interface WrappedStep<In, Out, Context> extends Step<In, Out, Context> {
  readonly [runWrapper]: Wrapper<In, Out, Context>;
}

export const isWrapped = <In, Out, Context>(step: Step<In, Out, Context>): step is WrappedStep<In, Out, Context> =>
  runWrapper in step;

/** Puts a wrapper around a step. The wrapper has to call that step with the same `call`, so that it keeps its name and options. */
export function wrapStep<In, Out, Context, Inner = Out>(
  step: Step<In, Inner, Context>,
  wrapper: Wrapper<In, Out, Context>,
  name = step.name,
): Step<In, Promise<Awaited<Out>>, Context> {
  const wrapped: Step<In, Promise<Awaited<Out>>, Context> = async (input, scope): Promise<Awaited<Out>> =>
    wrapper(input, scope, { label: stepNameIn(scope, name) });
  Object.defineProperty(wrapped, 'name', { value: name });
  return Object.assign(wrapped, { [runWrapper]: wrapper, [ownSettings]: ownSettingsOf(step) });
}

export const callWrapped = <In, Out, Context>(
  { [runWrapper]: wrapper }: WrappedStep<In, Out, Context>,
  input: In,
  scope: Scope<Context>,
  call: StepCall,
) => wrapper(input, scope, call);
