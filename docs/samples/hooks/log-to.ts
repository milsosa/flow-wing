import { createRunner, logTo, type Flow, type Hook, type Logger } from '@flow-wing/core';

export const logWith = async (
  placeOrder: Flow<number, void>,
  order: number,
  { console, openTelemetry }: { console: Logger; openTelemetry: () => Hook },
) => {
  // #region
  const runner = createRunner({ hooks: logTo(console) }); // every run

  await runner.run(placeOrder, order, { hooks: openTelemetry() }); // this run, which is logged too
  // #endregion
};
