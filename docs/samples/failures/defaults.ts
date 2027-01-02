import { createFlow, type Scope } from '@flow-wing/core';

interface Order {
  id: number;
}

// The payment service is busy twice, and the parcel service doesn't answer
export const calls = { chargeCard: 0, shipParcel: 0 };
const chargeCard = async ({ id }: Order) => {
  if (++calls.chargeCard < 3) throw new Error(`busy with order ${id}`);
};
const shipParcel = (_: Order, { signal }: Scope) => {
  calls.shipParcel++;
  return new Promise<void>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
};

// #region
export const flow = createFlow({ timeout: 1000, retry: { attempts: 3 } });

const placeOrder = flow('placeOrder', async (order: Order, { run }) => {
  await run(chargeCard, order, { timeout: 5000 }); // 3 tries, of 5 seconds each
  return run(shipParcel, order, { retry: false }); // one try, of 1 second
});
// #endregion
export { placeOrder };
