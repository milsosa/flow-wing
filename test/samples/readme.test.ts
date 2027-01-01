import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { flow, type FlowScope, type Result } from 'flow-wing';
import { expect, it, vi } from 'vitest';
import { holdOffers } from '../../docs/samples/readme/hold-trip.ts';
import { runWithOptions } from '../../docs/samples/readme/run-options.ts';
import { setOnce } from '../../docs/samples/readme/set-once.ts';
import { never, recorder, spy } from './helpers.ts';

it('set once, and two steps that differ', async () => {
  const shown = recorder();
  const loadCustomer = spy(async (): Promise<{ email: string }> => {
    if (loadCustomer.calls.length === 1) throw new Error('busy');
    return { email: 'jane@example.com' };
  });
  const sendEmail = spy(() => Promise.reject(new Error('refused')));
  const createPdf = () => sleep(2100, 'pdf'); // more than the 2 seconds of the others
  const sendInvoice = setOnce({ loadCustomer: () => loadCustomer(), createPdf, sendEmail: () => sendEmail() }, shown);
  await assert.rejects(sendInvoice({ id: 1 }), { message: 'sendInvoice > sendEmail: refused' });
  assert.equal(loadCustomer.calls.length, 2);
  assert.equal(sendEmail.calls.length, 1);
  assert.equal(shown.lines.length, 4);
});

it('the example to try prints what the text shows', async () => {
  const shown = recorder();
  for (const method of ['info', 'error', 'log'] as const) vi.spyOn(console, method).mockImplementation(shown[method]);
  await import('../../docs/samples/readme/try-it.ts');
  vi.restoreAllMocks();
  const withoutTimes = (text: string) => text.replace(/\(\d+ ms\)/g, '(… ms)').trim();
  const saved = readFileSync('docs/samples/readme/try-it.txt', 'utf8');
  expect(withoutTimes(shown.lines.join('\n'))).toBe(withoutTimes(saved));
});

it('holding a trip', async () => {
  const held = new Set<string>();
  const prices: Record<string, number> = { 'Air One': 180, 'Fly Two': 120 };
  const services = (hotelIsFull: boolean): Parameters<typeof holdOffers>[0] => ({
    listAirlines: () => ['Air One', 'Sky Three', 'Fly Two'],
    askAirline: (from, scope) => (from === 'Sky Three' ? never(from, scope) : { from, price: prices[from] ?? 0 }),
    pickCheapest: (answers: Result<{ from: string; price: number }>[]) => {
      const offers = answers.flatMap((answer) => (answer.ok ? [answer.value] : []));
      return offers.sort((a, b) => a.price - b.price)[0] ?? assert.fail('no offers');
    },
    askHotels: () => ({ from: 'hotel', price: 200 }),
    hold: ({ from }) => {
      if (hotelIsFull && from === 'hotel') throw new Error('full');
      held.add(from);
    },
    release: ({ from }) => void held.delete(from),
  });
  const offers = await holdOffers(services(false));
  assert.deepEqual(
    offers.map(({ from }) => from),
    ['Fly Two', 'hotel'],
  );
  held.clear();
  await assert.rejects(holdOffers(services(true)), /holdTrip > each > \[1\]: full/);
  assert.equal(held.size, 0);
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
