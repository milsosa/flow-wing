import type { StepInfo } from '../types/hooks.ts';
import type { StepOptions } from '../types/options.ts';
import type { Plugin, Plugins, PluginStep } from '../types/plugin.ts';
import type { Scope } from '../types/step.ts';
import { withInnerSteps } from './inner-steps.ts';
import { withUndos } from './undo.ts';
import { trackWork, work } from './work.ts';

/** Where a scope keeps the plugins of the app, in the order in which they go around a step. */
export const plugins = Symbol('plugins');
export type PluginList = readonly NamedPlugin[];
type NamedPlugin = readonly [name: string, plugin: Plugin<unknown>];

const parts = ['run', 'attempt'] as const;

const priorityOf = ([, { priority = 0 }]: NamedPlugin) => priority;

/** Sorts plugins. How the object is written makes no difference, so two that meet at the same place are a mistake. */
export function inOrder(given: Plugins = {}): PluginList {
  const sorted = Object.entries(given).sort((a, b) => priorityOf(b) - priorityOf(a));
  for (const part of parts) {
    const meeting = sorted.filter(([, plugin]) => plugin[part]);
    for (const [i, plugin] of meeting.entries()) {
      const next = meeting[i + 1];
      if (next && priorityOf(plugin) === priorityOf(next)) {
        throw new TypeError(
          `the plugins "${plugin[0]}" and "${next[0]}" have the same priority. Give the one that goes around the other a higher one`,
        );
      }
    }
  }
  return sorted;
}

/** Whether a flow can be a step in a run: if it was made with plugins, their options only work with the same ones. */
export const fits = (own: PluginList, run: PluginList = []) =>
  own.length === 0 ||
  (own.length === run.length && own.every(([name, plugin], i) => run[i]![0] === name && run[i]![1] === plugin));

/** Which step a plugin is called for, and where. */
interface Call {
  readonly part: (typeof parts)[number];
  readonly info: StepInfo;
  readonly options: StepOptions;
}

/** Runs a step, or one try of it, inside the plugins that it has an option for. */
export function insidePlugins<Out, Context>(
  call: Call,
  scope: Scope<Context>,
  execute: (scope: Scope<Context>) => Promise<Out>,
): Promise<Out> {
  let run = execute;
  for (const [name, plugin] of scope[plugins]?.toReversed() ?? []) {
    const value: unknown = Reflect.get(call.options, name);
    if (value === undefined || !plugin[call.part] || (call.info.kind === 'undo' && plugin.skipUndo)) continue;
    const inner = run;
    run = (around) => insideOne(plugin, value, call, around, inner);
  }
  return run(scope);
}

/** The plugin may stop waiting for the step, or fail after it, so what the step did is cancelled or undone then. */
const insideOne = <Out, Context>(
  plugin: Plugin<unknown>,
  value: unknown,
  { part, info, options }: Call,
  around: Scope<Context>,
  execute: (scope: Scope<Context>) => Promise<Out>,
): Promise<Out> =>
  withUndos(around, (scope) =>
    withInnerSteps(scope, async (start) => {
      scope.signal.throwIfAborted(); // or a cancelled run would still take a lock, or a turn
      const { track, watch, ended } = trackWork(scope[work], options.timeout || undefined);
      const step: PluginStep<Out> = {
        ...info,
        signal: scope.signal,
        options: { timeout: options.timeout, retry: options.retry },
        execute: (stop) =>
          watch(
            start((own) => execute({ ...scope, signal: stop ? AbortSignal.any([own, stop]) : own, [work]: track })),
          ),
        ended,
        // The one place where a value comes from outside the types.
        resolve: (output) => output as Out,
      };
      return plugin[part]!(typeof value === 'function' ? value(info.input) : value, step);
    }),
  );
