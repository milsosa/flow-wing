import type { StepOptions } from '../types/options.ts';

/** The options that a flow was made with. They count for the flow as a whole, wherever it is called. */
const madeWith = new WeakMap<object, StepOptions>();

export const keepOptions = (flow: object, options: StepOptions = {}) => void madeWith.set(flow, options);
export const optionsMadeWith = (step: object) => madeWith.get(step);
