import { match, P } from 'ts-pattern';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { asResult, flow, FlowError } from '../src/index.ts';
import type { Flow, FlowScope } from '../src/index.ts';

type Payment =
  | { type: 'card'; number: string; amount: number }
  | { type: 'iban'; iban: string; amount: number }
  | { type: 'free' };
type Context = { log: string[] };

class Declined extends Error {}

type Card = Extract<Payment, { type: 'card' }>;
const check = (card: Card) => {
  if (card.number === 'bad') throw new Declined('card declined');
};
const chargeCard = flow('chargeCard', async (card: Card, { run, context }: FlowScope<Context>) => {
  await run(check, card);
  context.log.push(`card ${card.amount}`);
  return { charged: card.amount };
});

const review = async (payment: { amount: number }) => (payment.amount > 0 ? ('in review' as const) : 'refused');

const pay = flow('pay', (payment: Payment, { run }: FlowScope<Context>) =>
  match(payment)
    .with({ type: 'iban', amount: P.number.gt(1000) }, (payment) => run(review, payment))
    .with({ type: 'iban', iban: P.select() }, async (iban) => iban.length)
    .with({ type: 'card' }, (payment) => run(chargeCard, payment))
    .with({ type: 'free' }, () => null)
    .exhaustive(),
);

const startPay = (payment: Payment, log: string[] = []) => pay(payment, { context: { log } });

describe('ts-pattern with run()', () => {
  it('routes to steps and flows, sharing the context, and infers the union of outputs', async () => {
    expectTypeOf(pay).toEqualTypeOf<
      Flow<Payment, 'in review' | 'refused' | number | { charged: number } | null, Context, undefined>
    >();
    const log: string[] = [];
    expect(await startPay({ type: 'card', number: '1', amount: 5 }, log)).toEqual({ charged: 5 });
    expect(log).toEqual(['card 5']);
    expect(await startPay({ type: 'iban', iban: 'DE1', amount: 5 })).toBe(3);
    expect(await startPay({ type: 'iban', iban: 'DE1', amount: 5000 })).toBe('in review');
    expect(await startPay({ type: 'free' })).toBeNull();
  });

  it('shows the branch taken in the error path', async () => {
    const error = await startPay({ type: 'card', number: 'bad', amount: 5 }).catch((e: unknown) => e);
    expect((error as FlowError).path).toEqual(['pay', 'chargeCard', 'check']);
  });

  it('reports an unhandled value from outside as a FlowError', async () => {
    const error = await startPay({ type: 'crypto' } as never).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(FlowError);
    expect((error as FlowError).path).toEqual(['pay']);
  });

  it('matches on failures through asResult()', async () => {
    const safePay = flow('safePay', async (payment: Payment, { run }: FlowScope<Context>) =>
      match(await run(asResult(pay), payment))
        .with({ ok: true }, () => 'paid')
        .with({ error: { cause: P.instanceOf(Declined) } }, () => 'try another card')
        .with({ ok: false }, ({ error }) => {
          throw error;
        })
        .exhaustive(),
    );
    const context = { log: [] };
    expect(await safePay({ type: 'free' }, { context })).toBe('paid');
    expect(await safePay({ type: 'card', number: 'bad', amount: 1 }, { context })).toBe('try another card');
  });

  // Checked by `npm run typecheck`, not at run time: each `@ts-expect-error` fails the
  // typecheck if the line below it compiles. The flows are built but never run.
  it('checks branches at compile time', () => {
    flow('f', (payment: Payment, { run }: FlowScope<Context>) =>
      match(payment)
        .with({ type: 'card' }, (payment) => run(chargeCard, payment))
        // @ts-expect-error iban and free are not handled
        .exhaustive(),
    );
    flow('f', (payment: Payment, { run }: FlowScope<Context>) =>
      match(payment)
        // @ts-expect-error chargeCard does not accept an iban payment
        .with({ type: 'iban' }, (payment) => run(chargeCard, payment))
        .otherwise(() => null),
    );
    flow('f', (payment: Payment, { run }) =>
      match(payment)
        // @ts-expect-error chargeCard needs a context this flow does not have
        .with({ type: 'card' }, (payment) => run(chargeCard, payment))
        .otherwise(() => null),
    );
  });
});

describe('run()', () => {
  it('infers the parameter of a function written on the spot', async () => {
    const f = flow('f', (payment: Payment, { run }: FlowScope<Context>) =>
      match(payment)
        .with({ type: 'iban' }, (transfer) => run(({ iban }) => iban.length, transfer))
        .otherwise(() => null),
    );
    expectTypeOf(f).returns.resolves.toEqualTypeOf<number | null>();
    expect(await f({ type: 'iban', iban: 'DE89', amount: 1 }, { context: { log: [] } })).toBe(4);
  });

  it('works with plain conditionals too', async () => {
    const double = async (n: number) => n * 2;
    const fail = (n: number) => {
      throw new Error(`${n} is below zero`);
    };
    const f = flow('f', (n: number, { run }) => (n > 0 ? run(double, n) : run(fail, n)));
    expectTypeOf(f).returns.resolves.toEqualTypeOf<number>();
    expect(await f(2)).toBe(4);
    await expect(f(-1)).rejects.toThrow('f > fail: -1 is below zero');
  });
});
