// Stands for separate packages: nothing here comes from flow-wing, not even a type.

/** The part of a step that these plugins use. */
interface Step<Out> {
  readonly signal: AbortSignal;
  readonly execute: () => Promise<Out>;
  readonly waitUntilEnded: () => Promise<void>;
  readonly resolveWith: (output: unknown) => Out;
}

/** Locks in this process: steps with the same name run one at a time. */
export function locks() {
  const lastInLine = new Map<string, Promise<void>>();
  return {
    priority: 200,
    async run<Out>(name: string, step: Step<Out>) {
      const previous = lastInLine.get(name) ?? Promise.resolve();
      let release = () => {};
      lastInLine.set(name, new Promise((resolve) => (release = resolve)));
      try {
        await previous;
        return await step.execute();
      } finally {
        void Promise.all([previous, step.waitUntilEnded()]).then(() => release());
      }
    },
  };
}

export function cache() {
  const saved = new Map<string, unknown>();
  return {
    priority: 300,
    skipUndo: true,
    async run<Out>(key: string, step: Step<Out>) {
      if (saved.has(key)) return step.resolveWith(saved.get(key));
      const output = await step.execute();
      saved.set(key, output);
      return output;
    },
  };
}

export interface Limit {
  take(): Promise<void>;
}
export const limits = {
  priority: 100,
  async attempt<Out>(limit: Limit, step: Step<Out>) {
    await limit.take();
    return step.execute();
  },
};

/** Lets no more calls through after `maxFailures`. */
export const breaker = (maxFailures: number) => ({ failures: 0, maxFailures });
export const breakers = {
  priority: 200,
  async attempt<Out>(state: ReturnType<typeof breaker>, step: Step<Out>) {
    if (state.failures >= state.maxFailures) throw new Error('the service is down');
    try {
      return await step.execute();
    } catch (error) {
      if (!step.signal.aborted) state.failures++;
      throw error;
    }
  },
};
