import { createFlow, createRunner, logTo, type Logger, type Scope } from '@flow-wing/core';

interface Order {
  id: number;
}
interface Customer {
  email: string;
}
interface Services {
  loadCustomer: (order: Order) => Promise<Customer>;
  createPdf: (from: { order: Order; customer: Customer }, scope: Scope) => Promise<string>;
  sendEmail: (mail: { to: string; pdf: string }) => Promise<void>;
}

export const setOnce = async (order: Order, { loadCustomer, createPdf, sendEmail }: Services, console: Logger) => {
  // #region
  // Set once: every step of the flows made with it gets a time limit and retries
  const flow = createFlow({ timeout: 2000, retry: { attempts: 3 } });

  const sendInvoice = flow('sendInvoice', async (order: Order, { run }) => {
    const customer = await run(loadCustomer, order);
    const pdf = await run(createPdf, { order, customer }, { timeout: 10_000 }); // needs more time
    await run(sendEmail, { to: customer.email, pdf }, { retry: false }); // the customer should get one email
  });

  // Set once too: every run is logged
  const runner = createRunner({ hooks: logTo(console) });
  await runner.run(sendInvoice, order);
  // #endregion
};
