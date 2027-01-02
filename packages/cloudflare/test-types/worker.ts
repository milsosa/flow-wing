// Checks that Cloudflare's real `WorkflowStep` fits the smaller interface in `src/index.ts`.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { flow } from 'flow-wing';
import { cloudflare } from '../src/index.ts';

const double = flow('double', (n: number, { run }) => run((m: number) => m * 2, n));

export class Double extends WorkflowEntrypoint<unknown, number> {
  override run({ payload }: WorkflowEvent<number>, step: WorkflowStep) {
    return double(payload, { journal: cloudflare(step) });
  }
}
