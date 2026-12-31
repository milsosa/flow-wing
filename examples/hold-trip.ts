// Runs offline: node examples/hold-trip.ts
// A customer picks a city, and the web shop holds the cheapest flight and a hotel for them, while they wait for the page.
//
// It takes about a second, so it doesn't have to survive a crash: the customer tries again, and a hold that nobody
// confirms ends by itself after 15 minutes.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { all, asResult, each, flow, retry, timeout, withUndo } from '../src/index.ts';
import type { Scope } from '../src/index.ts';

interface Offer {
  from: string;
  price: number;
}

// The services: plain functions, which know nothing about flow-wing. Only `signal` tells them to stop.
const held = new Set<string>();
const airlines: Record<string, { ms: number; price: number }> = {
  'Air One': { ms: 30, price: 180 },
  'Fly Two': { ms: 50, price: 120 },
  'Sky Three': { ms: 900, price: 90 },
};
const askAirline = async (name: string, { signal }: Scope): Promise<Offer> => {
  await sleep(airlines[name]!.ms, undefined, { signal });
  return { from: name, price: airlines[name]!.price };
};
const askHotels = async (city: string, { signal }: Scope): Promise<Offer> => {
  await sleep(40, undefined, { signal });
  return { from: `Hotel ${city}`, price: 200 };
};
const hold = async ({ from }: Offer, { signal }: Scope) => {
  await sleep(from.startsWith('Hotel') ? 100 : 20, undefined, { signal });
  if (from === 'Hotel Paris') throw new Error('the hotel is full');
  held.add(from);
  console.log(`  held ${from}`);
};
const release = async ({ from }: Offer) => {
  if (held.delete(from)) console.log(`  released ${from}`);
};

// An airline that fails or takes too long is left out.
const findFlight = flow<string>('findFlight')
  .pipe('list airlines', () => Object.keys(airlines))
  .pipe(each(asResult(timeout(askAirline, 200))))
  .pipe('cheapest', (answers) => {
    const offers = answers.flatMap((answer) => (answer.ok ? [answer.value] : []));
    if (offers.length === 0) throw new Error('no airline answered');
    return offers.reduce((best, offer) => (offer.price < best.price ? offer : best));
  });

const findHotel = retry(timeout(askHotels, 200), { attempts: 2 });

// Both are held at once. If one can't be, the other is released.
const holdOffer = flow<Offer>('holdOffer').also(withUndo(hold, release));

const holdTrip = flow<string>('holdTrip')
  .pipe('find', all({ flight: findFlight, hotel: findHotel }))
  .pipe('choose', ({ flight, hotel }) => [flight, hotel])
  .also('hold', each(holdOffer))
  .pipe('add up', (offers) => ({
    offers: offers.map(({ from }) => from),
    total: offers.reduce((total, { price }) => total + price, 0),
  }));

// How it runs: one call in a web server. When the customer closes the page, `page.signal` cancels the whole flow.
const server = createServer(async (request, response) => {
  const page = new AbortController();
  // Also called after a normal answer, but then the flow has ended and there is nothing left to cancel.
  response.on('close', () => page.abort(new Error('the customer left')));

  const city = new URL(request.url ?? '', 'http://localhost').searchParams.get('city') ?? 'Lisbon';
  try {
    const { offers, total } = await holdTrip(city, { signal: page.signal });
    response.end(`${offers.join(' and ')} for ${total}`);
  } catch (error) {
    console.error(`  log: ${(error as Error).message}`);
    response.writeHead(409).end('Sorry, that trip is not available');
  }
});

// Three customers visit the shop. The last one closes the page while the hotel is being held.
await once(server.listen(0, 'localhost'), 'listening');
const { port } = server.address() as AddressInfo;

const visit = async (title: string, city: string, signal?: AbortSignal) => {
  console.log(title);
  try {
    const page = await fetch(`http://localhost:${port}/?city=${city}`, { signal: signal ?? null });
    console.log(`  the customer sees: ${await page.text()}`);
  } catch {
    console.log('  the customer is gone');
  }
};

await visit('One airline is too slow, so it is left out', 'Lisbon');
await visit('The hotel is full, so the flight is released', 'Paris');
await visit('The customer closes the page, so the flight is released', 'Rome', AbortSignal.timeout(250));
server.close();
server.closeAllConnections(); // Deno keeps the connection of a customer who left
