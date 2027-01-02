// Pay for an order
//
// One checkout with three ways to pay. It retries when the bank doesn't answer, but not when the card is declined.
//
// Run it: node examples/checkout.ts
import { setTimeout as sleep } from 'node:timers/promises';
import { isMatching, match, P } from 'ts-pattern';
import { asResult, each, flow } from 'flow-wing';

type Payment =
  | { type: 'card'; number: string }
  | { type: 'transfer'; iban: string }
  | { type: 'voucher'; code: string };

interface Order {
  items: string[];
  payment: Payment;
}

interface Bill {
  payment: Payment;
  total: number;
}

class BankTimeout extends Error {}
class CardDeclined extends Error {}
class SoldOut extends Error {}

// Plain functions. None of them knows about flow-wing.
const checkStock = async (item: string) => {
  await sleep(70);
  if (item === 'unicorn') throw new SoldOut('the unicorn is sold out');
  return item;
};
const addUp = async (order: Order) => order.items.length * 400;
const review = async (bill: Bill) => sleep(120, `a person will review the ${bill.total} transfer`);

const bankAttempts = new WeakMap<object, number>();
const callBank = async (payment: { card: string; total: number }) => {
  await sleep(240);
  if (payment.card === '4000') throw new CardDeclined('no funds');
  if (payment.card === '5000') throw new BankTimeout('no answer');
  if (payment.card === '4222') {
    const tries = (bankAttempts.get(payment) ?? 0) + 1;
    bankAttempts.set(payment, tries);
    if (tries < 3) throw new BankTimeout('no answer');
  }
  return `charged ${payment.total} to ${payment.card}`;
};

// Retry on a condition: a timeout is worth another try, a declined card is not.
const chargeCard = flow('chargeCard', (payment: { card: string; total: number }, { run }) =>
  run(callBank, payment, {
    timeout: 500,
    retry: { attempts: 3, delay: 20, shouldRetry: isMatching({ cause: P.instanceOf(BankTimeout) }) },
  }),
);

// Branch on a condition: the first pattern that fits decides which step runs.
const pay = flow('pay', (bill: Bill, { run }) =>
  match(bill)
    .with({ payment: { type: 'card' } }, ({ payment, total }) => run(chargeCard, { card: payment.number, total }))
    .with({ payment: { type: 'transfer' }, total: P.number.gt(1000) }, (large) => run(review, large))
    .with({ payment: { type: 'transfer' } }, ({ payment }) => `debited ${payment.iban}`)
    .with({ payment: { type: 'voucher' } }, ({ payment }) => `used ${payment.code}`)
    .exhaustive(),
);

// Compose: small flows and functions become steps of a bigger flow.
const placeOrder = flow('placeOrder', async (order: Order, { run }) => {
  const [total] = await Promise.all([run(addUp, order), run(each(checkStock), order.items)]);
  return run(pay, { payment: order.payment, total });
});

// Handle errors: a failure becomes a value, and matching decides what the customer reads. An error that we don't expect
// says where it happened, which is for our log and not for the customer.
const checkout = flow('checkout', async (order: Order, { run }) => {
  const result = await run(asResult(placeOrder), order);
  return match(result)
    .with({ ok: true }, ({ value }) => `OK: ${value}`)
    .with({ error: { cause: P.instanceOf(CardDeclined) } }, () => 'Sorry: try another card')
    .with({ error: { cause: P.instanceOf(SoldOut) } }, ({ error }) => `Sorry: ${error.cause.message}`)
    .with({ ok: false }, ({ error }) => {
      console.error(`  log: ${error.message}`);
      return 'Sorry: something went wrong, and we are looking into it';
    })
    .exhaustive();
});

const lamp = (payment: Payment) => checkout({ items: ['lamp'], payment });

/** What can happen. Each case tells what the customer reads. */
export const cases = {
  'The bank answers the third time': () => lamp({ type: 'card', number: '4222' }),
  'The card has no funds': () => lamp({ type: 'card', number: '4000' }),
  'The bank never answers': () => lamp({ type: 'card', number: '5000' }),
  'An item is sold out': () => checkout({ items: ['lamp', 'unicorn'], payment: { type: 'voucher', code: 'XMAS' } }),
  'A small transfer': () => lamp({ type: 'transfer', iban: 'DE89' }),
  'A large transfer': () => checkout({ items: ['lamp', 'desk', 'sofa'], payment: { type: 'transfer', iban: 'DE89' } }),
  'A voucher': () => lamp({ type: 'voucher', code: 'XMAS' }),
  'Only the card, without the rest': () => chargeCard({ card: '4111', total: 400 }),
};

if (import.meta.main) {
  for (const [title, run] of Object.entries(cases)) {
    console.log(title);
    console.log(`  ${await run()}`);
  }
}
