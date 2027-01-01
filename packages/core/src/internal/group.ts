import type { StepOptions } from '../types/options.ts';
import type { PluginList } from './plugins.ts';

const runAsStep = Symbol('runAsStep');
export const ownSettings = Symbol('ownSettings');

interface OwnSettings {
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
  readonly [runAsStep]: Call<In, Out, Scope>;
  readonly [ownSettings]: OwnSettings;
}

export const isGroup = <In, Out, Scope>(step: Call<In, Out, Scope>): step is Group<In, Out, Scope> => runAsStep in step;

/** Makes a group, and names it, because bundlers may rename functions. */
export function makeGroup<In, Out, Scope, Fn extends Call<In, Out, Scope>>(
  name: string,
  call: Fn,
  run: Call<In, Out, Scope>,
  settings: OwnSettings = {},
): Fn {
  return Object.assign(Object.defineProperty(call, 'name', { value: name }), {
    [runAsStep]: run,
    [ownSettings]: settings,
  });
}

/** What a step does when it is called with `run`. */
export const stepFunctionOf = <In, Out, Scope>(step: Call<In, Out, Scope>) => (isGroup(step) ? step[runAsStep] : step);

/** Also for a wrapper around a group, such as `asResult(flow)`. */
export const ownSettingsOf = <In, Out, Scope>(
  step: Call<In, Out, Scope> & { readonly [ownSettings]?: OwnSettings },
): OwnSettings => step[ownSettings] ?? {};

/** The same step, but it receives a changed scope. */
export function withScope<In, Out, Before, After>(
  step: Call<In, Out, After>,
  changeScope: (scope: Before) => After,
): Call<In, Out, Before> {
  const stepWithNewScope = (input: In, scope: Before) => stepFunctionOf(step)(input, changeScope(scope));
  return isGroup(step) ? makeGroup(step.name, stepWithNewScope, stepWithNewScope, step[ownSettings]) : stepWithNewScope;
}
