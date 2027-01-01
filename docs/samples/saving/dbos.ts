import type { Flow, Journal } from 'flow-wing';

interface Saving {
  runStep<T>(work: () => Promise<T>, options: { name: string }): Promise<T>;
}

export const runOnDbos = async <Context>(
  placeOrder: Flow<number, void, Context>,
  order: number,
  context: Context,
  DBOS: Saving,
) => {
  // #region
  // DBOS, which saves to your Postgres database
  const journal: Journal = { record: ({ name }, work) => DBOS.runStep(work, { name }) };
  await placeOrder(order, { context, journal });
  // #endregion
};
