import type { StepInfo } from '../types/hooks.ts';
import type { StepOptions } from '../types/options.ts';
import type { Plugin, Plugins, PluginStep } from '../types/plugin.ts';
import type { Scope } from '../types/step.ts';
import { withCanceller } from './cancel.ts';
import { trustOutputType } from './journal.ts';
import { withInnerSteps } from './inner-steps.ts';
import { undoOnFailure } from './undo.ts';
import { mark, markOf, plugins, workReporter } from './marks.ts';
import { makeWorkTracker } from './track-work.ts';

export type PluginList = readonly NamedPlugin[];
type NamedPlugin = readonly [name: string, plugin: Plugin<unknown>];

const pluginMethods = ['run', 'attempt'] as const;

const priorityOf = ([, { priority = 0 }]: NamedPlugin) => priority;

/** Sorts plugins. How the object is written makes no difference, so two that meet at the same place are a mistake. */
export function sortPlugins(given: Plugins = {}): PluginList {
  const sorted = Object.entries(given).sort((a, b) => priorityOf(b) - priorityOf(a));
  for (const method of pluginMethods) {
    const samePlace = sorted.filter(([, plugin]) => plugin[method]);
    for (const [i, plugin] of samePlace.entries()) {
      const next = samePlace[i + 1];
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
export const canRunInside = (flowPlugins: PluginList, runPlugins: PluginList | undefined) =>
  flowPlugins.length === 0 ||
  (flowPlugins.length === runPlugins?.length &&
    flowPlugins.every(([name, plugin], i) => runPlugins[i]![0] === name && runPlugins[i]![1] === plugin));

/** Which step a plugin is called for, and where. */
interface PluginCall {
  readonly method: (typeof pluginMethods)[number];
  readonly info: StepInfo;
  readonly options: StepOptions;
}

/** What a step was given for a plugin. Not what every object has, such as `toString`. */
const optionFor = (name: string, options: StepOptions): unknown =>
  Object.hasOwn(options, name) ? Reflect.get(options, name) : undefined;

/** Runs a step, or one try of it, inside the plugins that it has an option for. */
export function runInsidePlugins<Out, Context>(
  call: PluginCall,
  scope: Scope<Context>,
  execute: (scope: Scope<Context>) => Promise<Out>,
): Promise<Out> {
  const addPlugin = (runInner: typeof execute, [name, plugin]: NamedPlugin): typeof execute => {
    const optionValue = optionFor(name, call.options);
    if (optionValue === undefined || !plugin[call.method] || (call.info.kind === 'undo' && plugin.skipUndo)) {
      return runInner;
    }
    return (outerScope) =>
      // A cancelled run must not take a lock, or a turn.
      outerScope.signal.aborted
        ? runInner(outerScope)
        : runInsidePlugin(plugin, optionValue, call, outerScope, runInner);
  };
  const run = markOf(scope, plugins)?.reduceRight(addPlugin, execute) ?? execute;
  return run(scope);
}

/** The plugin may stop waiting for the step, or fail after it, so what the step did is cancelled or undone then. */
const runInsidePlugin = <Out, Context>(
  plugin: Plugin<unknown>,
  optionValue: unknown,
  { method, info, options }: PluginCall,
  outerScope: Scope<Context>,
  execute: (scope: Scope<Context>) => Promise<Out>,
): Promise<Out> =>
  undoOnFailure(outerScope, (scope) =>
    withInnerSteps(scope, async (startStep) => {
      const { reportWork, trackExecution, waitUntilEnded } = makeWorkTracker(markOf(scope, workReporter));
      const startExecution = (stop: AbortSignal | undefined) =>
        startStep((inner) => {
          const innerScope = mark(inner, { [workReporter]: reportWork });
          if (!stop) return execute(innerScope);
          return withCanceller({ ...innerScope, signal: AbortSignal.any([inner.signal, stop]) }, execute);
        });
      const step: PluginStep<Out> = {
        ...info,
        signal: scope.signal,
        options: { timeout: options.timeout, retry: options.retry },
        execute: (stop) => trackExecution(startExecution(stop)),
        waitUntilEnded,
        resolveWith: trustOutputType,
      };
      return plugin[method]!(typeof optionValue === 'function' ? optionValue(info.input) : optionValue, step);
    }),
  );
