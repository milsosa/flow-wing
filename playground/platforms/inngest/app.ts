import { Inngest, NonRetriableError } from 'inngest';
import { serve } from 'inngest/node';
import { createServer } from 'node:http';
import { runFlow, type AppSettings, type Start } from '../../shared/run-flow.ts';

const settings = process.env as unknown as AppSettings;
const inngest = new Inngest({ id: 'playground', isDev: true, baseUrl: process.env.INNGEST! });

/** A flow that failed has undone its work, so Inngest must not try the whole run again. */
const giveUp = (error: Error) => {
  throw new NonRetriableError(error.message);
};

const order = inngest.createFunction(
  {
    id: 'order',
    retries: 10, // for crashes
    idempotency: 'event.data.id',
    triggers: [{ event: 'order' }],
    cancelOn: [{ event: 'cancel', match: 'data.id' }],
  },
  ({ event, step }) => {
    const run = event.data as Start;
    return runFlow(run, settings, { id: run.id, record: ({ name }, work) => step.run(name, work) }).catch(giveUp);
  },
);

createServer(serve({ client: inngest, functions: [order] })).listen(Number(process.env.PORT), '127.0.0.1');
