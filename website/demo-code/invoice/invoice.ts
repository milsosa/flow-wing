import { setTimeout as sleep } from 'node:timers/promises';
import { asResult, createFlow, createRunner, logTo, type Scope } from '@flow-wing/core';

interface Order {
  id: number;
  email: string;
  amount: number;
}

interface Email {
  to: string;
  text: string;
  logo?: string;
}

// The services take a moment, as real ones do. One is busy the first time, and one is far too slow
let calls = 0;
const loadCustomer = ({ email }: Order) => sleep(40, { name: 'Jane', email });
const loadTaxRate = async () => {
  await sleep(60);
  if (++calls === 1) throw new Error('busy');
  return 0.19;
};
const loadLogo = (_: Order, { signal }: Scope) => sleep(5000, 'logo.png', { signal });
const sendEmail = async ({ to, text }: Email) => {
  await sleep(120);
  console.log(`Sent to ${to}: ${text}`);
};

const flow = createFlow({ timeout: 1000, retry: { attempts: 3 } });
const runner = createRunner({ hooks: logTo(console) });

const sendInvoice = flow('sendInvoice', async (order: Order, { run }) => {
  const [customer, taxRate, logo] = await Promise.all([
    run(loadCustomer, order),
    run(loadTaxRate),
    run(asResult(loadLogo), order, { timeout: 200, retry: false }), // the email looks fine without it
  ]);
  const total = order.amount * (1 + taxRate);
  const email: Email = {
    to: customer.email,
    text: `Hi ${customer.name}, invoice ${order.id} is €${total}, tax included.`,
    logo: logo.ok ? logo.value : undefined,
  };
  await run(sendEmail, email, { retry: false });
});

// In a worker, this is the handler of one message from the queue
await runner.run(sendInvoice, { id: 42, email: 'jane@example.com', amount: 100 });
