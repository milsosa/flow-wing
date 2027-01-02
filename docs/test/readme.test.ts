import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { flow, type FlowScope, type Result } from '@flow-wing/core';
import { expect, it, vi } from 'vitest';
import { reserveOffers } from '../samples/readme/reserve-trip.ts';
import { runWithOptions } from '../samples/readme/run-options.ts';
import { setOnce } from '../samples/readme/set-once.ts';
import { never, recorder, spy } from './helpers.ts';

it('set once, and two steps that differ', async () => {
  const shown = recorder();
  const loadCustomer = spy(async (): Promise<{ email: string }> => {
    if (loadCustomer.calls.length === 1) throw new Error('busy');
    return { email: 'jane@example.com' };
  });
  const sendEmail = spy(() => Promise.reject(new Error('refused')));
  const createPdf = () => sleep(2100, 'pdf'); // more than the 2 seconds of the others
  const services = { loadCustomer: () => loadCustomer(), createPdf, sendEmail: () => sendEmail() };
  await assert.rejects(setOnce({ id: 1 }, services, shown), { message: 'sendInvoice > sendEmail: refused' });
  assert.equal(loadCustomer.calls.length, 2);
  assert.equal(sendEmail.calls.length, 1);
  assert.equal(shown.lines.length, 4);
});

it('the example to try prints what the text shows', async () => {
  const shown = recorder();
  for (const method of ['info', 'error', 'log'] as const) vi.spyOn(console, method).mockImplementation(shown[method]);
  await import('../samples/readme/try-it.ts');
  vi.restoreAllMocks();
  const withoutTimes = (text: string) => text.replace(/\(\d+ ms\)/g, '(… ms)').trim();
  const saved = readFileSync('docs/samples/readme/try-it.txt', 'utf8');
  expect(withoutTimes(shown.lines.join('\n'))).toBe(withoutTimes(saved));
});

it('reserving a trip', async () => {
  const reserved = new Set<string>();
  const prices: Record<string, number> = { 'Air One': 180, 'Fly Two': 120 };
  let offersMade = 0;
  const newId = () => `offer-${++offersMade}`;
  const services = (hotelIsFull: boolean): Parameters<typeof reserveOffers>[0] => ({
    listAirlines: () => ['Air One', 'Sky Three', 'Fly Two'],
    askAirline: (from, scope) =>
      from === 'Sky Three' ? never(from, scope) : { id: newId(), from, price: prices[from] ?? 0 },
    pickCheapest: (answers: Result<{ id: string; from: string; price: number }>[]) => {
      const offers = answers.flatMap((answer) => (answer.ok ? [answer.value] : []));
      return offers.sort((a, b) => a.price - b.price)[0] ?? assert.fail('no offers');
    },
    askHotels: () => ({ id: newId(), from: 'hotel', price: 200 }),
    reserve: ({ id, from }) => {
      if (hotelIsFull && from === 'hotel') throw new Error('full');
      reserved.add(id);
    },
    release: ({ id }) => void reserved.delete(id),
  });
  const offers = await reserveOffers(services(false));
  assert.deepEqual(
    offers.map(({ from }) => from),
    ['Fly Two', 'hotel'],
  );
  await assert.rejects(reserveOffers(services(true)), /reserveTrip > each > \[1\]: full/);
  assert.deepEqual(
    [...reserved],
    offers.map(({ id }) => id),
  ); // the first trip is still reserved
});

it('options of a run', async () => {
  const signup = flow(
    'signup',
    async (email: string, { context }: FlowScope<{ db: { name: string } }>) => `${email} in ${context.db.name}`,
  );
  const shown = recorder();
  assert.equal(await runWithOptions(signup, { name: 'users' }, shown), 'jane@example.com in users');
  assert.equal(shown.lines.length, 1);
});
