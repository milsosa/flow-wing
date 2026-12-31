import type { StepInfo } from './hooks.ts';
import type { StepOptions } from './options.ts';

/**
 * Adds an option to every step of an app, such as `lock` or `limit`, and acts on the steps that use it. It is a plain object, so
 * a package with a plugin doesn't need flow-wing to run. `Value` is what a step gives as the option.
 *
 * Experimental: this may still change in a minor version.
 * @example
 * const limits = (): Plugin<Limit> => ({
 *   async attempt(limit, step) {
 *     await limit.take(); // every try waits for its turn
 *     return step.execute();
 *   },
 * });
 */
export interface Plugin<Value> {
  /** Around the step with all its tries, such as for a lock or a cache. */
  run?<Out>(value: Value, step: PluginStep<Out>): Promise<Out>;
  /** Around each try, before its time starts, such as for a rate limit or a circuit breaker. */
  attempt?<Out>(value: Value, step: PluginStep<Out>): Promise<Out>;
  /** Leaves out the undo of a step, which otherwise gets the same option. A cache needs this, or a refund never runs. */
  readonly skipUndo?: boolean;
  /** The plugin with the highest one goes around the others. 0 by default. */
  readonly priority?: number;
}

/** What a plugin gets next to the value of its option. */
export interface PluginStep<Out> extends StepInfo {
  /** The timeout and retry that count for this step. */
  readonly options: StepOptions;
  /** Runs the step, or one try of it. A signal can stop it earlier, such as when a lock is lost. */
  readonly execute: (signal?: AbortSignal) => Promise<Out>;
  /**
   * Resolves when the step has really stopped working. After a timeout or a cancel, its function may still be. That one gets the
   * closest `timeout` around it once more, or 30 seconds without one.
   */
  readonly waitUntilEnded: () => Promise<void>;
  /** Gives an output from elsewhere, such as a saved one, instead of running the step. */
  readonly resolveWith: (output: unknown) => Out;
}

/** Plugins by the name that steps use for their option. */
export type Plugins = Readonly<Record<string, Plugin<unknown>>>;
export type NoPlugins = Readonly<Record<never, Plugin<unknown>>>;

type ValueOf<Given> = Given extends { run(value: infer Value, ...rest: never): unknown }
  ? Value
  : Given extends { attempt(value: infer Value, ...rest: never): unknown }
    ? Value
    : Given extends Plugin<infer Value>
      ? Value
      : never;

/**
 * The options of a step: `timeout`, `retry`, and one for each plugin, as a value or as a function of the step's input. A value that
 * is a function itself has to come from such a function.
 */
export type OptionsWith<Given extends Plugins, In> = StepOptions & {
  readonly [Name in keyof Given]?:
    | Exclude<ValueOf<Given[Name]>, (...args: never) => unknown>
    | ((input: In) => ValueOf<Given[Name]>);
};
