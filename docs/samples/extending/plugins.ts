import type { Plugin } from '@flow-wing/core'; // only a type, nothing is loaded

// What a step gives as its limit
export interface Limit {
  take(): Promise<void>; // resolves when it is your turn
}

// Makes one limit, which knows when the next turn is
export const callsPerSecond = (calls: number): Limit => {
  let nextTurn = 0;
  return {
    async take() {
      const turn = Math.max(nextTurn, Date.now());
      nextTurn = turn + 1000 / calls;
      await new Promise((resolve) => setTimeout(resolve, turn - Date.now()));
    },
  };
};

// The plugin. It only waits for the limit that a step gives
export const limits = (): Plugin<Limit> => ({
  priority: 100,
  async attempt(limit, step) {
    await limit.take(); // every try waits for its turn
    return step.execute();
  },
});

export const caching = (saved: Map<string, unknown>): Plugin<string> => ({
  priority: 300,
  skipUndo: true, // an undo must run, and not get the saved output of its step
  async run(key, step) {
    if (saved.has(key)) return step.resolveWith(saved.get(key));
    const output = await step.execute();
    saved.set(key, output);
    return output;
  },
});
