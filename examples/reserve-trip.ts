// Reserve a flight and a hotel
//
// A customer picks a city, and the web shop reserves the cheapest flight and a hotel for them, while they wait for the page.
//
// It takes about a second, so it doesn't have to survive a crash: the customer tries again. This relies on the airline
// and the hotel: they have to end a reservation that nobody confirms.
//
// Run it: node examples/reserve-trip.ts
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { asResult, createRunner, each, flow, logTo, withUndo } from '@flow-wing/core';
import type { Scope } from '@flow-wing/core';

interface Offer {
  /** New for each search, so that releasing one customer's offer leaves the others alone. */
  id: string;
  from: string;
  price: number;
}

// The services: plain functions, which know nothing about flow-wing. Only `signal` tells them to stop.
export const reserved = new Set<string>();
const airlines: Record<string, { ms: number; price: number }> = {
  'Air One': { ms: 30, price: 180 },
  'Fly Two': { ms: 50, price: 120 },
  'Sky Three': { ms: 900, price: 90 },
};
const askAirline = async ({ airline, city }: { airline: string; city: string }, { signal }: Scope): Promise<Offer> => {
  const { ms, price } = airlines[airline]!;
  await sleep(ms, undefined, { signal });
  if (city === 'Oslo') throw new Error('no connection');
  return { id: crypto.randomUUID(), from: airline, price };
};
const askHotels = async (city: string, { signal }: Scope): Promise<Offer> => {
  await sleep(40, undefined, { signal });
  return { id: crypto.randomUUID(), from: `Hotel ${city}`, price: 200 };
};
const reserve = async ({ id, from }: Offer, { signal }: Scope) => {
  await sleep(from.startsWith('Hotel') ? 100 : 20, undefined, { signal });
  if (from === 'Hotel Paris') throw new Error('the hotel is full');
  reserved.add(id);
  console.log(`  reserved ${from}`);
};
const release = async ({ id, from }: Offer) => {
  await sleep(25);
  if (reserved.delete(id)) console.log(`  released ${from}`);
};

// An airline that fails or takes too long is left out.
const findFlight = flow('findFlight', async (city: string, { run }) => {
  const requests = Object.keys(airlines).map((airline) => ({ airline, city }));
  const answers = await run(each(asResult(askAirline), { timeout: 200 }), requests);
  const offers = answers.flatMap((answer) => (answer.ok ? [answer.value] : []));
  if (offers.length === 0) throw new Error('no airline answered');
  return offers.reduce((best, offer) => (offer.price < best.price ? offer : best));
});

const reserveOffer = withUndo(reserve, release);

const reserveTrip = flow('reserveTrip', async (city: string, { run }) => {
  const [flight, hotel] = await Promise.all([
    run(findFlight, city),
    run(askHotels, city, { timeout: 200, retry: { attempts: 2 } }),
  ]);
  await run(each(reserveOffer), [flight, hotel]); // both at once. If one can't be reserved, the other is released
  return { offers: [flight.from, hotel.from], total: flight.price + hotel.price };
});

/** Runs every flow of the app, and logs each step. One per app. */
const runner = createRunner({ hooks: logTo(console) });

// How it runs: one call in a web server. When the customer closes the page, `page.signal` cancels the whole flow.
const server = createServer(async (request, response) => {
  const page = new AbortController();
  // Also called after a normal answer, but then the flow has ended and there is nothing left to cancel.
  response.on('close', () => page.abort(new Error('the customer left')));

  const city = new URL(request.url ?? '', 'http://localhost').searchParams.get('city') ?? 'Lisbon';
  try {
    const { offers, total } = await runner.run(reserveTrip, city, { signal: page.signal });
    response.end(`${offers.join(' and ')} for ${total}`);
  } catch {
    response.writeHead(409).end('Sorry, that trip is not available');
  }
});

let listening: Promise<number> | undefined;
const startServer = () =>
  (listening ??= once(server.listen(0, 'localhost'), 'listening').then(() => {
    server.unref();
    return (server.address() as AddressInfo).port;
  }));

const visit = async (city: string, signal?: AbortSignal) => {
  try {
    const page = await fetch(`http://localhost:${await startServer()}/?city=${city}`, { signal: signal ?? null });
    return `the customer sees: ${await page.text()}`;
  } catch {
    return 'the customer is gone';
  }
};

/** What can happen. Each case tells how it ended for the customer. */
export const cases = {
  'One airline is too slow, so it is left out': () => visit('Lisbon'),
  'No airline answers, so nothing is reserved': () => visit('Oslo'),
  'The hotel is full, so the flight is released': () => visit('Paris'),
  'The customer closes the page, so the flight is released': () => visit('Rome', AbortSignal.timeout(250)),
};

if (import.meta.main) {
  for (const [title, run] of Object.entries(cases)) {
    console.log(title);
    console.log(`  ${await run()}`);
  }
  server.close();
  server.closeAllConnections(); // Deno keeps the connection of a customer who left
}
