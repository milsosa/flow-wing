/** The steps made by this library. They stop by themselves when the run is cancelled, because the steps inside them do. */
const builtIns = new WeakSet<object>();

export const isBuiltIn = (step: object) => builtIns.has(step);

/** Marks a step made by this library. Its name is set here because bundlers may rename functions. */
export function builtIn<Fn extends object>(name: string, step: Fn): Fn {
  builtIns.add(step);
  return Object.defineProperty(step, 'name', { value: name, configurable: true });
}
