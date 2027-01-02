/** Far from the limit, also when a step has many plugins. Each of them takes part of the stack too. */
const mostAtOnce = 10;

/** How many flows are starting, each inside the one before. */
let starting = 0;

/**
 * Calls the function of a flow. A flow starts its first step at once, so flows inside each other, such as one that calls itself for
 * each page, would fill the stack. After a few of them, the next one waits until the stack is empty.
 */
export function spareTheStack<Out>(call: () => Promise<Out>): Promise<Out> {
  if (starting >= mostAtOnce) return Promise.resolve().then(call);
  starting++;
  try {
    return call();
  } finally {
    starting--; // it has started, and may still be running
  }
}
