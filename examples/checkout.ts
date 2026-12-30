// Runs offline: node examples/checkout.ts
// One checkout that combines most of flow-wing. The README has a diagram of it.
import { isMatching, match, P } from 'ts-pattern';
import { all, attempt, each, flow, retry, timeout } from '../src/index.ts';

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

// Plain functions. None of them knows about flow-wing.
const checkStock = async (item: string) => {
  if (item === 'unicorn') throw new Error('unicorn is sold out');
  return item;
};
const addUp = async (order: Order) => order.items.length * 400;
const review = async (bill: Bill) => `a person will review the ${bill.total} transfer`;

let bankCalls = 0;
const callBank = async ({ card, total }: { card: string; total: number }) => {
  if (card === '4000') throw new CardDeclined('no funds');
  if (++bankCalls < 3) throw new BankTimeout('no answer');
  return `charged ${total} to ${card}, after ${bankCalls} calls`;
};

// Retry on a condition: a timeout is worth another try, a declined card is not.
const chargeCard = flow<{ card: string; total: number }>('chargeCard').pipe(
  retry(timeout(callBank, 500), {
    attempts: 3,
    delay: (failures) => failures * 20,
    when: isMatching({ cause: P.instanceOf(BankTimeout) }),
  }),
);

// Branch on a condition: the first pattern that fits decides which step runs.
const pay = flow<Bill>('pay').pipe('route', (bill, { to }) =>
  match(bill)
    .with({ payment: { type: 'card' } }, ({ payment, total }) => to(chargeCard)({ card: payment.number, total }))
    .with({ payment: { type: 'transfer' }, total: P.number.gt(1000) }, to(review))
    .with({ payment: { type: 'transfer' } }, ({ payment }) => `debited ${payment.iban}`)
    .with({ payment: { type: 'voucher' } }, ({ payment }) => `used ${payment.code}`)
    .exhaustive(),
);

// Compose: small flows and functions become steps of a bigger flow.
const placeOrder = flow<Order>('placeOrder')
  .pipe(
    'prepare',
    all({
      items: flow<Order>('stock')
        .pipe((order) => order.items)
        .pipe(each(checkStock)),
      total: addUp,
      payment: (order) => order.payment,
    }),
  )
  .pipe(pay);

// Handle errors: a failure becomes a value, and matching decides what it means.
const checkout = flow<Order>('checkout')
  .pipe(attempt(placeOrder))
  .pipe('answer', (result) =>
    match(result)
      .with({ ok: true }, ({ value }) => `OK: ${value}`)
      .with({ error: { cause: P.instanceOf(CardDeclined) } }, () => 'Sorry: try another card')
      .with({ ok: false }, ({ error }) => `Failed: ${error.message}`)
      .exhaustive(),
  );

const orders: Order[] = [
  { items: ['lamp'], payment: { type: 'card', number: '4111' } },
  { items: ['lamp'], payment: { type: 'card', number: '4000' } },
  { items: ['lamp'], payment: { type: 'transfer', iban: 'DE89' } },
  { items: ['lamp', 'desk', 'sofa'], payment: { type: 'transfer', iban: 'DE89' } },
  { items: ['lamp'], payment: { type: 'voucher', code: 'XMAS' } },
  { items: ['lamp', 'unicorn'], payment: { type: 'voucher', code: 'XMAS' } },
];

for (const order of orders) console.log(await checkout(order));

// Watch it run: middleware wraps every step.
bankCalls = 0;
await chargeCard(
  { card: '4111', total: 400 },
  {
    middleware: [
      async ({ path }, next) => {
        const start = performance.now();
        try {
          return await next();
        } finally {
          console.log(path.join(' > '), `${(performance.now() - start).toFixed(1)} ms`);
        }
      },
    ],
  },
);
