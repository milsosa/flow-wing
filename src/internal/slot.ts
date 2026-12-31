import type { Scope } from '../types/step.ts';

/** Where one step of a flow leaves a value for the next one. It keeps the type of the value, and a value for each run. */
export class Slot<Value> {
  private readonly values = new WeakMap<Scope, { readonly value: Value }>();

  put(run: Scope, value: Value) {
    this.values.set(run, { value });
  }

  /** Takes the value out, so that a long run doesn't hold on to the values it no longer needs. */
  take(run: Scope): Value {
    const found = this.values.get(run);
    if (!found) throw new Error('the step before this one has not run');
    this.values.delete(run);
    return found.value;
  }
}
