// #region
import { match, P } from 'ts-pattern';
// #endregion
import { flow } from '@flow-wing/core';

interface Card {
  type: 'card';
  number: string;
}
interface Transfer {
  type: 'transfer';
  amount: number;
}
export type Payment = Card | Transfer | { type: 'voucher'; code: string };
interface Services {
  chargeCard: (card: Card) => string;
  review: (transfer: Transfer) => string;
  debit: (transfer: Transfer) => string;
}

export const payWith = ({ chargeCard, review, debit }: Services) => {
  // #region
  const pay = flow('pay', (payment: Payment, { run }) =>
    match(payment)
      .with({ type: 'card' }, (card) => run(chargeCard, card))
      .with({ type: 'transfer', amount: P.number.gt(1000) }, (transfer) => run(review, transfer))
      .with({ type: 'transfer' }, (transfer) => run(debit, transfer))
      .with({ type: 'voucher' }, ({ code }) => `used ${code}`)
      .exhaustive(),
  );
  // #endregion
  return pay;
};
