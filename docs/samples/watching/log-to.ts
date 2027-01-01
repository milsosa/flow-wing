import { createFlow, logTo, type Flow, type Logger } from 'flow-wing';

export const logWith = (console: Logger) => {
  // #region
  const flow = createFlow({ hooks: logTo(console) }); // every flow made with it
  // #endregion
  return flow;
};

export const logOne = async (placeOrder: Flow<number, void>, order: number, console: Logger) => {
  // #region
  await placeOrder(order, { hooks: logTo(console) }); // this run
  // #endregion
};
