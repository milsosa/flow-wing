import type { Flow, Journal } from '@flow-wing/core';

interface Saving {
  workflowID: string | undefined;
  runStep<T>(work: () => Promise<T>, options: { name: string }): Promise<T>;
}

export const runOnDbos = async <Context>(
  placeOrder: Flow<number, void, Context>,
  order: number,
  context: Context,
  DBOS: Saving,
) => {
  // #region
  // DBOS, which saves to your Postgres database. Inside your workflow:
  const id = DBOS.workflowID;
  if (!id) throw new Error('expected a DBOS workflow');
  const journal: Journal = { id, record: ({ name }, work) => DBOS.runStep(work, { name }) };
  await placeOrder(order, { context, journal });
  // #endregion
};
