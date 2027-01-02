/** More than a flow that calls itself needs, such as for each folder in a folder, and far less than what fills the memory. */
const deepest = 1000;

/**
 * Fails a flow that calls itself without end. Otherwise it would fill the memory and end the process, and nothing could catch that.
 * Only for what calls other steps, and not for undos, so that whatever has run can also be undone.
 */
export function assertNotTooDeep(path: readonly string[]): void {
  if (path.length > deepest) {
    throw new RangeError(
      `more than ${deepest} steps are inside each other. Does "${path.at(-1)}" call itself without end?`,
    );
  }
}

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
