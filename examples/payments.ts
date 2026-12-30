// Runs offline: node examples/payments.ts
// Pattern matching picks the branch, flow-wing runs it.
import { match, P } from 'ts-pattern';
import { attempt, flow } from '../src/index.ts';

type Payment =
  | { type: 'card'; number: string; amount: number }
  | { type: 'transfer'; iban: string; amount: number }
  | { type: 'voucher'; code: string };

type Card = Extract<Payment, { type: 'card' }>;

class CardDeclined extends Error {}

const chargeCard = flow<Card>('chargeCard')
  .pipe('authorize', async (card) => {
    if (card.number.endsWith('0')) throw new CardDeclined('no funds');
    return card;
  })
  .pipe('capture', async (card) => `charged ${card.amount} to ${card.number}`);

const review = async (payment: { amount: number }) => `reviewing ${payment.amount}`;

const pay = flow<Payment>('pay').pipe(
  'route',
  (payment, { to }) =>
    match(payment)
      .with({ type: 'card' }, to(chargeCard))
      .with({ type: 'transfer', amount: P.number.gt(1000) }, to(review))
      .with({ type: 'transfer', iban: P.select() }, async (iban) => `debited ${iban}`)
      .with({ type: 'voucher', code: P.select() }, (code) => `used ${code}`)
      .exhaustive(), // remove a case above and this stops compiling
);

const checkout = flow<Payment>('checkout')
  .pipe(attempt(pay))
  .pipe('report', (result) =>
    match(result)
      .with({ ok: true, value: P.select() }, (message) => message)
      .with(
        { ok: false, error: { cause: P.instanceOf(CardDeclined) } },
        ({ error }) => `try another card (${error.message})`,
      )
      .with({ ok: false }, ({ error }) => {
        throw error;
      })
      .exhaustive(),
  );

const payments: Payment[] = [
  { type: 'card', number: '4111', amount: 20 },
  { type: 'card', number: '4000', amount: 20 },
  { type: 'transfer', iban: 'DE89', amount: 50 },
  { type: 'transfer', iban: 'DE89', amount: 5000 },
  { type: 'voucher', code: 'XMAS' },
];

for (const payment of payments) console.log(await checkout(payment));
