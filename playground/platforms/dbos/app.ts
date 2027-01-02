import { DBOS } from '@dbos-inc/dbos-sdk';
import type { Journal } from '@flow-wing/core';
import { runFlow, type AppSettings, type Start } from '../../shared/run-flow.ts';
import { serveApp } from '../../shared/serve-app.ts';

const settings = process.env as unknown as AppSettings;
const journal = (): Journal => {
  const id = DBOS.workflowID;
  if (!id) throw new Error('expected a DBOS workflow');
  return { id, record: ({ name }, work) => DBOS.runStep(work, { name }) };
};
const order = DBOS.registerWorkflow((run: Start) => runFlow(run, settings, journal()), { name: 'order' });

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
