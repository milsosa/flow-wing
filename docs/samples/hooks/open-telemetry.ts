// #region
import { openTelemetry } from '@flow-wing/otel';
// #endregion
import type { Flow } from '@flow-wing/core';

export const trace = async (placeOrder: Flow<number, void>, order: number) => {
  // #region
  await placeOrder(order, { hooks: openTelemetry() });
  // #endregion
};
