import type { Flow } from 'flow-wing';

interface Saving {
  runStep<T>(work: () => Promise<T>, options: { name: string }): Promise<T>;
}

export const saveWithDbos = async <Context>(
  placeOrder: Flow<number, void, Context>,
  order: number,
  context: Context,
  DBOS: Saving,
) => {
  // #region
  // DBOS, which saves to your Postgres database
  await placeOrder(order, { context, saveWith: (name, work) => DBOS.runStep(work, { name }) });
  // #endregion
};
