import { createRunner, logTo, type Flow, type Logger } from '@flow-wing/core';

export const logWith = (console: Logger) => {
  // #region
  const runner = createRunner({ hooks: logTo(console) }); // every run
  // #endregion
  return runner;
};

export const logOne = async (placeOrder: Flow<number, void>, order: number, console: Logger) => {
  // #region
  await placeOrder(order, { hooks: logTo(console) }); // this run
  // #endregion
};
