import { createServer } from 'node:http';
import { createServices, type Offer } from './services.ts';

// What goes wrong. Here you choose it in the page
const services = createServices({ 'Reserve hotel': 'fails' });
const { listAirlines, askAirline, askHotels, reserve } = services;

const pickCheapest = (offers: Offer[]) => {
  if (offers.length === 0) throw new Error('no airline answered');
  return offers.reduce((a, b) => (b.price < a.price ? b : a));
};

const findFlight = async (city: string) => {
  const airlines = await listAirlines(city);
  const offers = await Promise.all(airlines.map((airline) => askAirline(airline)));
  return pickCheapest(offers);
};

const reserveTrip = async (city: string) => {
  const [flight, hotel] = await Promise.all([
    findFlight(city),
    askHotels(city),
  ]);
  await Promise.all([reserve(flight), reserve(hotel)]);
  return [flight, hotel];
};

const server = createServer(async (request, response) => {
  try {
    const offers = await reserveTrip('Lisbon');
    response.end(JSON.stringify(offers));
  } catch {
    response.writeHead(409).end('Sorry, not available');
  }
});
server.listen(3000);
