import { flow } from '@flow-wing/core';

const bookFlight = async (city: string) => `a flight to ${city}`;
const bookHotel = async (city: string) => `a hotel in ${city}`;

/** Both steps start at once in each of these flows, and every one of them runs two steps. */
export const inAList = flow('inAList', async (city: string, { run }) => {
  const bookings = [run(bookFlight, city), run(bookHotel, city)];
  await Promise.all(bookings);
});

export const inVariables = flow('inVariables', async (city: string, { run }) => {
  const flight = run(bookFlight, city);
  const hotel = run(bookHotel, city);
  await Promise.all([flight, hotel]);
});

export const awaitedOneByOne = flow('awaitedOneByOne', async (city: string, { run }) => {
  const flight = run(bookFlight, city);
  const hotel = run(bookHotel, city);
  return [await flight, await hotel];
});

export const pushedInALoop = flow('pushedInALoop', async (cities: readonly string[], { run }) => {
  const bookings: Promise<string>[] = [];
  for (const city of cities) bookings.push(run(bookHotel, city));
  await Promise.all(bookings);
});
