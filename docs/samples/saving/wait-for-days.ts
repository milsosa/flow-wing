import { flow, type FlowScope } from '@flow-wing/core';

interface Order {
  paid: boolean;
}

export const waitForDays = (sendInvoice: (order: Order) => void, sendReminder: (order: Order) => void) => {
  const isPaid = ({ paid }: Order) => paid;
  // #region
  const DAY = 24 * 60 * 60 * 1000;

  interface Services {
    sleep(name: string, ms: number): Promise<void>; // on Cloudflare: (name, ms) => step.sleep(name, ms)
  }

  const invoice = flow('invoice', async (order: Order, { run, context }: FlowScope<Services>) => {
    await run(sendInvoice, order);
    await context.sleep('before the reminder', 3 * DAY);
    if (!(await run(isPaid, order))) await run(sendReminder, order);
  });
  // #endregion
  return invoice;
};
