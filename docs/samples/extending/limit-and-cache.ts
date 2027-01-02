import { createFlow } from '@flow-wing/core';
import { caching, callsPerSecond, limits } from './plugins.ts';

interface Order {
  customerId: string;
}
interface Services {
  loadOrder: (id: string) => Order;
  loadCustomer: (order: Order) => string;
  sendInvoice: (from: { order: Order; customer: string }) => void;
}

export const limitAndCache = ({ loadOrder, loadCustomer, sendInvoice }: Services) => {
  // #region
  const flow = createFlow({
    retry: { attempts: 3 },
    plugins: { limit: limits(), cache: caching(new Map()) },
  });

  // Our customer service accepts 10 calls per second. Every step that calls it shares this limit
  const customerServiceLimit = callsPerSecond(10);

  const invoice = flow('invoice', async (id: string, { run }) => {
    const order = await run(loadOrder, id);
    const customer = await run(loadCustomer, order, {
      cache: ({ customerId }) => customerId, // a customer that was loaded before is not loaded again
      limit: customerServiceLimit, // waits for its turn
    });
    return run(sendInvoice, { order, customer });
  });
  // #endregion
  return invoice;
};
