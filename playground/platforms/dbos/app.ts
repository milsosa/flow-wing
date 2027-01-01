import { DBOS, Error }  from '@dbos-inc/dbos-sdk';
import type { SaveWith } from 'flow-wing';
import { runFlow, type AppSettings, type Start } from '../../shared/run-flow.ts';
import { serveApp } from '../../shared/serve-app.ts';

const settings = process.env as unknown as AppSettings;
const order = DBOS.registerWorkflow(
  (run: Start) => {
    let changed: unknown;
    const saveWith: SaveWith = async (name, work) => {
      // DBOS has found that the code isn't the same any more, so not even an undo may run
      if (changed) throw changed;
      return DBOS.runStep(work, { name }).catch((error: unknown) => {
        if (error instanceof Error.DBOSUnexpectedStepError) changed = error;
        throw error;
      });
    };
    return runFlow(run, settings, saveWith, { anyOrder: true });
  },
  { name: 'order' },
);

DBOS.setConfig({ name: 'playground', systemDatabaseUrl: process.env.DATABASE!, logLevel: process.env.SHOW_LOGS ? 'info' : 'error' });
await DBOS.launch();

serveApp({
  start: async (run) => void (await DBOS.startWorkflow(order, { workflowID: run.id })(run)),
  async ended({ id }) {
    const status = await DBOS.getWorkflowStatus(id);
    if (status?.status === 'SUCCESS') return { output: String(status.output) };
    if (status?.status === 'ERROR') return { error: (status.error as Error).message };
    if (status?.status === 'CANCELLED') return { error: 'cancelled' };
    return undefined;
  },
  cancel: ({ id }) => DBOS.cancelWorkflow(id),
});
