import { DBOS, DBOSClient, Error } from '@dbos-inc/dbos-sdk';
import type { SaveWith } from 'flow-wing';
import { runFlow, type AppSettings, type Start } from '../../shared/run-flow.ts';
import { serveApp } from '../../shared/serve-app.ts';

const settings = process.env as unknown as AppSettings;
// Asks outside the run, because what a run asks is saved as one of its steps
const client = await DBOSClient.create({ systemDatabaseUrl: process.env.DATABASE! });
const countSavedSteps = async (id: string) =>
  ((await client.listWorkflowSteps(id)) ?? []).filter(({ name }) => name !== 'version').length;

const order = DBOS.registerWorkflow(
  async (run: Start) => {
    let changed: unknown;
    const saveWith: SaveWith = async (name, work) => {
      // DBOS has found that the code isn't the same any more, so not even an undo may run
      if (changed) throw changed;
      return DBOS.runStep(work, { name }).catch((error: unknown) => {
        if (error instanceof Error.DBOSUnexpectedStepError) changed = error;
        throw error;
      });
    };
    return runFlow(run, settings, saveWith, { anyOrder: true, savedSteps: await countSavedSteps(run.id) });
  },
  { name: 'order' },
);

DBOS.setConfig({
  name: 'playground',
  systemDatabaseUrl: process.env.DATABASE!,
  logLevel: process.env.SHOW_LOGS ? 'info' : 'error',
});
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
