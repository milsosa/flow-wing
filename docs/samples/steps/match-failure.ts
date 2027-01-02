import { asResult, flow, type Flow } from '@flow-wing/core';
import { match, P } from 'ts-pattern';
import type { Payment } from './choose.ts';

export class CardDeclined extends Error {}

export const checkOut = (pay: Flow<Payment, string>) => {
  // #region
  const checkout = flow('checkout', async (payment: Payment, { run }) =>
    match(await run(asResult(pay), payment))
      .with({ ok: true }, ({ value }) => value)
      .with({ error: { cause: P.instanceOf(CardDeclined) } }, () => 'try another card')
      .with({ ok: false }, ({ error }) => {
        throw error;
      })
      .exhaustive(),
  );
  // #endregion
  return checkout;
};
