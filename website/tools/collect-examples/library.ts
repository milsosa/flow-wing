// flow-wing as the scripts get it while they are recorded: the same, and each flow that a case starts is watched.
import * as real from '@flow-wing/core';
import type { Hook, Logger } from '@flow-wing/core';
import { recordTo } from '../../src/browser/flow-events.js';

export * from '@flow-wing/core';

export interface RunEvent {
  on: 'start' | 'retry' | 'saved' | 'end';
  path: string[];
  t: number;
  /** Where the script calls the step, as `line:column`. */
  at?: string;
  [detail: string]: unknown;
}

let watching: { hooks: Hook; log: Hook; runs: Promise<unknown>[] } | undefined;

/** Records every flow that is started from now on. A flow that is given no hooks is logged to `logger`. */
export function watchRuns(logger: Logger) {
  const events: RunEvent[] = [];
  const runs: Promise<unknown>[] = [];
  const write = (event: RunEvent) => void events.push(event.on === 'start' ? { ...event, at: placeInScript() } : event);
  watching = { hooks: recordTo(write, () => performance.now()), log: real.logTo(logger), runs };
  return { events, allEnded: () => Promise.allSettled(runs) };
}

export const flow: typeof real.flow = (...given) => watched(real.flow(...given));
export const createFlow = ((options) => {
  const make = real.createFlow(options);
  return (...given: Parameters<typeof make>) => watched(make(...given));
}) as typeof real.createFlow;

/** The flow itself, except that a call of it from outside a flow is recorded. Inside a flow, the hooks are passed on already. */
function watched<Made extends object>(made: Made): Made {
  return new Proxy(made, {
    apply(flow: any, self, [input, options = {}]) {
      if (!watching || options.path?.length) return Reflect.apply(flow, self, [input, options]);
      const own = options.hooks ? [options.hooks].flat() : [watching.log];
      const run = Reflect.apply(flow, self, [input, { ...options, hooks: [...own, watching.hooks] }]);
      watching.runs.push(run);
      return run;
    },
  });
}

/** The innermost line of the script in the stack. Hooks don't say where a step is called, so this finds out. */
function placeInScript() {
  const limit = Error.stackTraceLimit;
  Error.stackTraceLimit = 50;
  const line = new Error().stack!.split('\n').find((one) => one.includes('/examples/'));
  Error.stackTraceLimit = limit;
  return /:(\d+:\d+)\)?$/.exec(line ?? '')?.[1];
}
