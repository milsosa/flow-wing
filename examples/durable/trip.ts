// Books a trip: a flight and a hotel at once, then the payment, then the tickets.
import { all, flow } from '../../src/index.ts';
import type { Scope } from '../../src/index.ts';

export interface Trip {
  readonly id: string;
  readonly city: string;
}

/** Every call can be repeated: the trip's id says it's the same one. */
export interface Agency {
  book(what: 'flight' | 'hotel', tripId: string): Promise<string>;
  cancel(what: 'flight' | 'hotel', tripId: string): Promise<void>;
  charge(tripId: string): Promise<void>;
  refund(tripId: string): Promise<void>;
  sendTickets(tripId: string): Promise<string>;
}

type Call = Scope<Agency>;
const bookFlight = ({ id }: Trip, { context }: Call) => context.book('flight', id);
const cancelFlight = ({ id }: Trip, { context }: Call) => context.cancel('flight', id);
const bookHotel = ({ id }: Trip, { context }: Call) => context.book('hotel', id);
const cancelHotel = ({ id }: Trip, { context }: Call) => context.cancel('hotel', id);
const charge = ({ id }: Trip, { context }: Call) => context.charge(id);
const refund = ({ id }: Trip, { context }: Call) => context.refund(id);
const sendTickets = ({ id }: Trip, { context }: Call) => context.sendTickets(id);

export const bookTrip = flow<Trip, Agency>('bookTrip')
  .do(
    'book',
    all({
      flight: flow<Trip, Agency>('flight').pipe(bookFlight, { undo: cancelFlight }),
      hotel: flow<Trip, Agency>('hotel').pipe(bookHotel, { undo: cancelHotel }),
    }),
  )
  .do(charge, { undo: refund })
  .pipe(sendTickets);
