// #region
import { asResult, each, flow, withUndo } from '@flow-wing/core';
// #endregion
import type { Result, Step } from '@flow-wing/core';

interface Offer {
  id: string;
  from: string;
  price: number;
}
interface Services {
  listAirlines: Step<string, string[] | Promise<string[]>>;
  askAirline: Step<string, Offer | Promise<Offer>>;
  pickCheapest: (answers: Result<Offer>[]) => Offer;
  askHotels: Step<string, Offer | Promise<Offer>>;
  reserve: Step<Offer, void | Promise<void>>;
  release: (offer: Offer) => void;
}

export const reserveOffers = async (services: Services, signal?: AbortSignal) => {
  const { listAirlines, askAirline, pickCheapest, askHotels, reserve, release } = services;
  // #region
  const findFlight = flow('findFlight', async (city: string, { run }) => {
    const airlines = await run(listAirlines, city);
    const answers = await run(each(asResult(askAirline), { timeout: 200 }), airlines); // too slow? leave it out
    return pickCheapest(answers);
  });

  const reserveOffer = withUndo(reserve, release);

  const reserveTrip = flow('reserveTrip', async (city: string, { run }) => {
    const [flight, hotel] = await Promise.all([
      run(findFlight, city),
      run(askHotels, city, { timeout: 200, retry: { attempts: 2 } }),
    ]);
    await run(each(reserveOffer), [flight, hotel]); // one can't be reserved? release the other
    return [flight, hotel];
  });

  const offers = await reserveTrip('Lisbon', { signal }); // aborted when the customer leaves
  // #endregion
  return offers;
};
