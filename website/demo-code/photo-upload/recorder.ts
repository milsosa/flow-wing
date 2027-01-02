// Keeps the log and the events of one visit at a time.
import { recordTo } from '../../src/browser/flow-events.js';

let start = 0;
const now = () => performance.now() - start;

export const lines: { at: number; text: string }[] = [];
export const steps: object[] = []; // for the picture
export const restart = () => {
  start = performance.now();
  lines.length = steps.length = 0;
};

const keep = (text: string) => void lines.push({ at: Math.round(now()), text });
export const logger = { info: keep, error: keep };
export const watch = recordTo((event: object) => steps.push(event), now);
