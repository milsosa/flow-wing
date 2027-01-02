import { createServer } from 'node:http';
import { asResult, createRunner, each, flow, logTo, withUndo } from '@flow-wing/core';
import { createServices, type Offer } from './services.ts';

// What goes wrong. Here you choose it in the page
const services = createServices({ 'Reserve hotel': 'fails' });
const { listAirlines, askAirline, askHotels, reserve, release } = services;

const pickCheapest = (offers: Offer[]) => {
  if (offers.length === 0) throw new Error('no airline answered');
  return offers.reduce((a, b) => (b.price < a.price ? b : a));
};

const findFlight = flow('findFlight', async (city: string, { run }) => {
  const airlines = await run(listAirlines, city);
  const answers = await run(each(asResult(askAirline), { timeout: 200 }), airlines);
  // Too slow or failed? Left out
  const offers = answers.flatMap((one) => (one.ok ? [one.value] : []));
  return pickCheapest(offers);
});

const reserveOffer = withUndo(reserve, release);

const reserveTrip = flow('reserveTrip', async (city: string, { run }) => {
  const [flight, hotel] = await Promise.all([
    run(findFlight, city),
    run(askHotels, city, { timeout: 200, retry: { attempts: 2 } }),
  ]);
  await run(each(reserveOffer), [flight, hotel]);
  return [flight, hotel];
});

const runner = createRunner({ hooks: logTo(console) });
const server = createServer(async (request, response) => {
  const page = new AbortController();
  response.on('close', () => page.abort(new Error('the customer left')));
  try {
    const offers = await runner.run(reserveTrip, 'Lisbon', { signal: page.signal });
    response.end(JSON.stringify(offers));
  } catch {
    response.writeHead(409).end('Sorry, not available');
  }
});
server.listen(3000);
