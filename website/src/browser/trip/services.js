// The services that the demo shows, with a note of every call for the timeline
import { createServices } from '../../../demo-code/trip/services.ts';

/** The services, which note when each call starts and ends, and how. `how` says how each of them behaves. */
export function recordServices(how, now) {
  const services = createServices(how);
  const { reserved } = services;
  const calls = [];
  const open = new Set();
  const failedIn = new Map(); // the row of each error

  /** `noteOf` says what came out of a call. flow-wing takes the name of a step from its function. */
  const recorded = (name, rowOf, noteOf, done = 'done') => {
    const call = async (input, scope) => {
      const entry = { step: name, row: rowOf(input), from: now(), to: undefined, end: undefined, note: '' };
      calls.push(entry);
      try {
        const output = await services[name](input, scope);
        Object.assign(entry, { end: done, note: noteOf(output) });
        return output;
      } catch (error) {
        failedIn.set(error, entry.row);
        const { aborted, reason } = scope?.signal ?? {};
        Object.assign(
          entry,
          aborted
            ? { end: 'stopped', note: /took longer/.test(reason?.message) ? 'too slow' : 'cancelled' }
            : { end: 'failed', note: error.message },
        );
        throw error;
      } finally {
        entry.to = now();
      }
    };
    const tracked = (input, scope) => {
      const answer = call(input, scope);
      open.add(answer);
      const close = () => open.delete(answer);
      answer.then(close, close);
      return answer;
    };
    return Object.defineProperty(tracked, 'name', { value: name });
  };
  const rowOfOffer = ({ isHotel }) => (isHotel ? 'Reserve hotel' : 'Reserve flight');
  const price = (offer) => `$${offer.price}`;
  return {
    calls,
    reserved,
    listAirlines: recorded(
      'listAirlines',
      () => 'Airline list',
      (names) => `${names.length} airlines`,
    ),
    askAirline: recorded('askAirline', (name) => name, price),
    askHotels: recorded('askHotels', () => 'Hotels', price),
    reserve: recorded('reserve', rowOfOffer, () => 'reserved'),
    release: recorded(
      'release',
      rowOfOffer,
      (wasReserved) => (wasReserved ? 'released' : 'nothing reserved'),
      'undone',
    ),
    /** The row of the call that threw this error, if one did. */
    rowOf: (error) => failedIn.get(error),
    /** Some calls may go on when the trip has failed already. */
    async finish() {
      while (open.size > 0) await Promise.allSettled(open);
    },
  };
}
