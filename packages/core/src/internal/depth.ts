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

/**
 * How many flows may start inside each other before the next one waits for an empty stack. It doesn't limit how many run: flows side by
 * side don't count, and none is refused. The next one only starts a moment later, before any timer or request.
 *
 * With five plugins around each flow, the stack was full after 30 to 60 of them, so 10 leaves room for more plugins and for the stack
 * of the app. A higher number would gain nothing, because that moment is far shorter than a step.
 */
const mostNestedStarts = 10;

/** How many flows are starting right now, each inside the one before. It is 0 again before anything else gets its turn. */
let nestedStarts = 0;

/**
 * Calls the function of a flow. A flow starts its first step at once, so flows inside each other, such as one that calls itself for
 * each page, would fill the stack.
 */
export function spareTheStack<Out>(call: () => Promise<Out>): Promise<Out> {
  if (nestedStarts >= mostNestedStarts) return Promise.resolve().then(call);
  nestedStarts++;
  try {
    return call();
  } finally {
    nestedStarts--; // it has started, and may still be running
  }
}
