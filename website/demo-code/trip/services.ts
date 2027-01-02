// Made-up services, which wait and then answer or fail. What you choose on
// the page comes in as `choices`, such as { Hotels: 'fails' }.
import { setTimeout as sleep } from 'node:timers/promises';

/** Gets a `signal` if somebody may cancel the call. */
interface Cancellable {
  signal?: AbortSignal;
}

export interface Offer {
  /** New for each search, so a release can't touch what others reserved. */
  id: string;
  from: string;
  price: number;
  isHotel?: boolean;
}

const airlines: Record<string, { ms: number; price: number }> = {
  'Air One': { ms: 30, price: 180 },
  'Fly Two': { ms: 50, price: 120 },
  'Sky Three': { ms: 80, price: 90 },
};

export function createServices(choices: Record<string, string>) {
  const reserved = new Map<string, string>(); // who it is from, by offer
  let hotelTries = 0;

  return {
    reserved,
    async listAirlines(_city: string, { signal }: Cancellable = {}) {
      await sleep(30, undefined, { signal });
      if (choices['Airline list'] === 'fails') throw new Error('no connection');
      return Object.keys(airlines);
    },
    async askAirline(name: string, { signal }: Cancellable = {}): Promise<Offer> {
      const { ms, price } = airlines[name]!;
      await sleep(choices[name] === 'slow' ? 900 : ms, undefined, { signal });
      if (choices[name] === 'fails') throw new Error('no connection');
      return { id: crypto.randomUUID(), from: name, price };
    },
    async askHotels(city: string, { signal }: Cancellable = {}): Promise<Offer> {
      hotelTries += 1;
      await sleep(40, undefined, { signal });
      const isBusy = choices.Hotels === 'once' && hotelTries === 1;
      if (isBusy || choices.Hotels === 'fails') throw new Error('busy');
      return {
        id: crypto.randomUUID(),
        from: `Hotel ${city}`,
        price: 200,
        isHotel: true,
      };
    },
    async reserve({ id, from, isHotel }: Offer, { signal }: Cancellable = {}) {
      await sleep(isHotel ? 100 : 20, undefined, { signal });
      if (isHotel && choices['Reserve hotel'] === 'fails') throw new Error('full');
      if (!isHotel && choices['Reserve flight'] === 'fails') throw new Error('sold out');
      reserved.set(id, from);
    },
    async release({ id }: Offer) {
      await sleep(25);
      return reserved.delete(id);
    },
  };
}
