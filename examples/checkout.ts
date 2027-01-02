// Pay for an order
//
// One checkout with three ways to pay. It retries when the payment service is silent, but not when the card is declined.
//
// Run it: node examples/checkout.ts
import { setTimeout as sleep } from 'node:timers/promises';
import { isMatching, match, P } from 'ts-pattern';
import { asResult, each, flow } from '@flow-wing/core';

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

class PaymentTimeout extends Error {}
class CardDeclined extends Error {}
class SoldOut extends Error {}

// Plain functions. None of them knows about flow-wing.
const checkStock = async (item: string) => {
  await sleep(70);
  if (item === 'unicorn') throw new SoldOut('the unicorn is sold out');
  return item;
};
const calculateTotal = async (order: Order) => order.items.length * 400;
const review = async (bill: Bill) => sleep(120, `a person will review the ${bill.total} transfer`);

let serviceIsBusyFor = 0; // how many calls
const callPaymentService = async ({ card, total }: { card: string; total: number }) => {
  await sleep(240);
  if (card === '4000') throw new CardDeclined('no funds');
  if (card === '5000' || serviceIsBusyFor-- > 0) throw new PaymentTimeout('no answer');
  return `charged ${total} to ${card}`;
};

// Retry on a condition: a timeout is worth another try, a declined card is not.
const chargeCard = flow('chargeCard', (payment: { card: string; total: number }, { run }) =>
  run(callPaymentService, payment, {
    timeout: 500,
    retry: { attempts: 3, delay: 20, shouldRetry: isMatching({ cause: P.instanceOf(PaymentTimeout) }) },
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
  const [total] = await Promise.all([run(calculateTotal, order), run(each(checkStock), order.items)]);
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

const buyLamp = (payment: Payment) => checkout({ items: ['lamp'], payment });

/** What can happen. Each case tells what the customer reads. */
export const cases = {
  'The payment service answers the third time': () => {
    serviceIsBusyFor = 2;
    return buyLamp({ type: 'card', number: '4111' });
  },
  'The card has no funds': () => buyLamp({ type: 'card', number: '4000' }),
  'The payment service never answers': () => buyLamp({ type: 'card', number: '5000' }),
  'An item is sold out': () => checkout({ items: ['lamp', 'unicorn'], payment: { type: 'voucher', code: 'XMAS' } }),
  'A small transfer': () => buyLamp({ type: 'transfer', iban: 'DE89' }),
  'A large transfer': () => checkout({ items: ['lamp', 'desk', 'sofa'], payment: { type: 'transfer', iban: 'DE89' } }),
  'A voucher': () => buyLamp({ type: 'voucher', code: 'XMAS' }),
  'Only the card, without the rest': () => chargeCard({ card: '4111', total: 400 }),
};

if (import.meta.main) {
  for (const [title, run] of Object.entries(cases)) {
    console.log(title);
    console.log(`  ${await run()}`);
  }
}
