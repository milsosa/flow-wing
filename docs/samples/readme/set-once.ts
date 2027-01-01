import { createFlow, logTo, type Logger, type Scope } from 'flow-wing';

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

export const setOnce = ({ loadCustomer, createPdf, sendEmail }: Services, console: Logger) => {
  // #region
  // Set once: every step of the flows made with it gets a time limit, retries and a log line
  const flow = createFlow({ timeout: 2000, retry: { attempts: 3 }, hooks: logTo(console) });

  const sendInvoice = flow('sendInvoice', async (order: Order, { run }) => {
    const customer = await run(loadCustomer, order);
    const pdf = await run(createPdf, { order, customer }, { timeout: 10_000 }); // needs more time
    await run(sendEmail, { to: customer.email, pdf }, { retry: false }); // the customer should get one email
  });
  // #endregion
  return sendInvoice;
};
