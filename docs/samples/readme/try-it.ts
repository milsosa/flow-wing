import { setTimeout as sleep } from 'node:timers/promises';
import { asResult, createFlow, createRunner, logTo, type Scope } from '@flow-wing/core';

interface Order {
  id: number;
  email: string;
}

// The services: one fails the first time, and one is too slow
let calls = 0;
const loadCustomer = async ({ email }: Order) => ({ name: 'Jane', email });
const loadTaxRate = async () => {
  if (++calls === 1) throw new Error('busy');
  return 0.19;
};
const loadLogo = (_: Order, { signal }: Scope) => sleep(5000, 'logo.png', { signal });
const sendEmail = async ({ to, text }: { to: string; text: string }) => console.log(`To ${to}: ${text}`);

const flow = createFlow({ timeout: 1000, retry: { attempts: 3 } });
const runner = createRunner({ hooks: logTo(console) });

const sendInvoice = flow('sendInvoice', async (order: Order, { run }) => {
  const [customer, taxRate, logo] = await Promise.all([
    run(loadCustomer, order),
    run(loadTaxRate),
    run(asResult(loadLogo), order, { timeout: 100, retry: false }), // the invoice works without it
  ]);
  const text = `${customer.name}, invoice ${order.id}, tax ${taxRate * 100}%, ${logo.ok ? 'with' : 'without'} logo`;
  await run(sendEmail, { to: customer.email, text }, { retry: false });
});

// In a worker, this is the handler of one message from the queue
await runner.run(sendInvoice, { id: 42, email: 'jane@example.com' });
