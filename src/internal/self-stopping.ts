/**
 * Steps that only wait for the steps inside them, such as `all` and flows. When a run is cancelled the steps inside stop, and
 * so these stop too. They have to be waited for, because their error says more precisely where the run was.
 */
const selfStoppingSteps = new WeakSet<object>();

export const isSelfStopping = (step: object) => selfStoppingSteps.has(step);

/** Marks a step as self-stopping, and names it, because bundlers may rename functions. */
export function selfStopping<Fn extends object>(name: string, step: Fn): Fn {
  selfStoppingSteps.add(step);
  return Object.defineProperty(step, 'name', { value: name, configurable: true });
}
