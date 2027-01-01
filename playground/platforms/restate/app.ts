import * as restate from '@restatedev/restate-sdk';
import { runFlow, type AppSettings } from '../../shared/run-flow.ts';
import { saveIn } from './save-in.ts';

const settings = process.env as unknown as AppSettings;
const order = restate.workflow({
  name: 'order',
  handlers: {
    run: (ctx: restate.WorkflowContext, kind: string) =>
      runFlow({ id: ctx.key, kind }, settings, saveIn(ctx)).catch((error: Error) => {
        throw new restate.TerminalError(error.message);
      }),
  },
});

await restate.serve({ services: [order], port: Number(process.env.PORT) });
