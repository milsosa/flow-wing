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

type TripScope = Scope<Agency>;
const bookFlight = ({ id }: Trip, { context }: TripScope) => context.book('flight', id);
const cancelFlight = ({ id }: Trip, { context }: TripScope) => context.cancel('flight', id);
const bookHotel = ({ id }: Trip, { context }: TripScope) => context.book('hotel', id);
const cancelHotel = ({ id }: Trip, { context }: TripScope) => context.cancel('hotel', id);
const charge = ({ id }: Trip, { context }: TripScope) => context.charge(id);
const refund = ({ id }: Trip, { context }: TripScope) => context.refund(id);
const sendTickets = ({ id }: Trip, { context }: TripScope) => context.sendTickets(id);

export const bookTrip = flow<Trip, Agency>('bookTrip')
  .also(
    'book',
    all({
      flight: flow<Trip, Agency>('flight').pipe(bookFlight, { undo: cancelFlight }),
      hotel: flow<Trip, Agency>('hotel').pipe(bookHotel, { undo: cancelHotel }),
    }),
  )
  .also(charge, { undo: refund })
  .pipe(sendTickets);
