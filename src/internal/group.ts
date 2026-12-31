import type { StepOptions } from '../types/options.ts';
import type { PluginList } from './plugins.ts';

const body = Symbol('body');
export const madeWith = Symbol('madeWith');

interface MadeWith {
  /** They count for the group as a whole, wherever it is called. */
  readonly options?: StepOptions | undefined;
  /** The plugins that its options are for. */
  readonly plugins?: PluginList | undefined;
}

type Call<In, Out, Scope> = (input: In, scope: Scope) => Out;

/**
 * A step that calls other steps, such as a flow or `each`, instead of doing the work itself. When a run is cancelled the
 * steps inside stop, and so does the group, but it has to be waited for: they may still be undoing their work.
 */
interface Group<In, Out, Scope> extends Call<In, Out, Scope> {
  /** What runs when it is a step. A flow does something else when the app calls it: it starts a run. */
  readonly [body]: Call<In, Out, Scope>;
  readonly [madeWith]: MadeWith;
}

export const isGroup = <In, Out, Scope>(step: Call<In, Out, Scope>): step is Group<In, Out, Scope> => body in step;

/** Makes a group, and names it, because bundlers may rename functions. */
export function group<In, Out, Scope, Fn extends Call<In, Out, Scope>>(
  name: string,
  call: Fn,
  run: Call<In, Out, Scope>,
  given: MadeWith = {},
): Fn {
  return Object.assign(Object.defineProperty(call, 'name', { value: name }), { [body]: run, [madeWith]: given });
}

/** What a step does when it is called with `run`. */
export const bodyOf = <In, Out, Scope>(step: Call<In, Out, Scope>) => (isGroup(step) ? step[body] : step);

/** Also for a layer around a group, such as `asResult(flow)`. */
export const madeWithOf = <In, Out, Scope>(step: Call<In, Out, Scope> & { readonly [madeWith]?: MadeWith }): MadeWith =>
  step[madeWith] ?? {};

/** The same step, but it receives a changed scope. */
export function withScope<In, Out, Before, After>(
  step: Call<In, Out, After>,
  change: (scope: Before) => After,
): Call<In, Out, Before> {
  const changed = (input: In, scope: Before) => bodyOf(step)(input, change(scope));
  return isGroup(step) ? group(step.name, changed, changed, step[madeWith]) : changed;
}
