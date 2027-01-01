import type { SaveWith } from 'flow-wing';

/** AWS fails a run whose code has changed, and then not even an undo may run. */
export function saveIn(step: SaveWith): SaveWith {
  return step;
}
