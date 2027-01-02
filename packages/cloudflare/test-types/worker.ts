// Checks that Cloudflare's real `WorkflowEvent` and `WorkflowStep` fit the smaller interfaces in `src/index.ts`.
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { flow } from '@flow-wing/core';
import { cloudflare } from '../src/index.ts';

const double = flow('double', (n: number, { run }) => run((m: number) => m * 2, n));

export class Double extends WorkflowEntrypoint<unknown, number> {
  override run(event: WorkflowEvent<number>, step: WorkflowStep) {
    return double(event.payload, { journal: cloudflare(event, step) });
  }
}
