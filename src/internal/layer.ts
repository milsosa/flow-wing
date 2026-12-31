import type { Scope, Step } from '../types/step.ts';
import type { StepCall } from './run-step.ts';

const callLayer = Symbol('callLayer');
type CallLayer<In, Out, Context> = (input: In, scope: Scope<Context>, call: StepCall) => Promise<Awaited<Out>>;

/** A step that does something around another one, such as `withUndo`, but isn't a step of its own in paths and hooks. */
interface LayeredStep<In, Out, Context> extends Step<In, Out, Context> {
  readonly [callLayer]: CallLayer<In, Out, Context>;
}

export const isLayered = <In, Out, Context>(step: Step<In, Out, Context>): step is LayeredStep<In, Out, Context> =>
  callLayer in step;

/** Puts a layer around a step. It has to call that step with the same `call`, so that it keeps its name and options. */
export function layered<In, Out, Context>(
  name: string,
  layer: CallLayer<In, Out, Context>,
): Step<In, Promise<Awaited<Out>>, Context> {
  const step: Step<In, Promise<Awaited<Out>>, Context> = (input, scope) => layer(input, scope, { label: name });
  return Object.assign(Object.defineProperty(step, 'name', { value: name }), { [callLayer]: layer });
}

export const callThroughLayer = <In, Out, Context>(
  { [callLayer]: layer }: LayeredStep<In, Out, Context>,
  input: In,
  scope: Scope<Context>,
  call: StepCall,
) => layer(input, scope, call);
