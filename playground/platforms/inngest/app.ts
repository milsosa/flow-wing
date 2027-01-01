import { Inngest, NonRetriableError } from 'inngest';
import { serve } from 'inngest/node';
import { createServer } from 'node:http';
import { runFlow, type AppSettings, type Start } from '../../shared/run-flow.ts';

const settings = process.env as unknown as AppSettings;
const inngest = new Inngest({ id: 'playground', isDev: true, baseUrl: process.env.INNGEST! });

const order = inngest.createFunction(
  // The retries are for crashes: a step that fails has already had its tries
  { id: 'order', retries: 10, idempotency: 'event.data.id', triggers: [{ event: 'order' }], cancelOn: [{ event: 'cancel', match: 'data.id' }] },
  ({ event, step }) =>
    runFlow(event.data as Start, settings, (name, work) =>
      step.run(name, () =>
        work().catch((error: Error) => {
          throw new NonRetriableError(error.message);
        }),
      ),
    ),
);

createServer(serve({ client: inngest, functions: [order] })).listen(Number(process.env.PORT), '127.0.0.1');
