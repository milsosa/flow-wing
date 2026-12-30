/** The steps made by this library. They stop by themselves when the run is cancelled, because the steps inside them do. */
const librarySteps = new WeakSet<object>();

export const isLibraryStep = (step: object) => librarySteps.has(step);

/** Marks a step made by this library. Its name is set here because bundlers may rename functions. */
export function libraryStep<Fn extends object>(name: string, step: Fn): Fn {
  librarySteps.add(step);
  return Object.defineProperty(step, 'name', { value: name, configurable: true });
}
