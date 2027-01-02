// The services around the order, in memory. What matters is the promises they make, listed at each one.

export interface Order {
  readonly id: string;
}

export type Outcome =
  | { readonly type: 'OrderShipped'; readonly orderId: string; readonly tracking: string }
  | { readonly type: 'OrderRejected'; readonly orderId: string; readonly reason: string }
  /** Something could not be undone, so a person has to look at it. */
  | { readonly type: 'OrderNeedsAttention'; readonly orderId: string; readonly reason: string };

export interface Services {
  readonly orders: {
    claim(orderId: string, worker: string): Promise<Outcome | undefined>;
    start(orderId: string): Promise<void>;
    cancel(orderId: string): Promise<void>;
    save(outcome: Outcome, worker: string): Promise<void>;
  };
  readonly stock: { reserve(orderId: string): Promise<void>; release(orderId: string): Promise<void> };
  readonly payments: { charge(orderId: string): Promise<void>; refund(orderId: string): Promise<void> };
  readonly courier: { ship(orderId: string): Promise<string>; cancel(orderId: string): Promise<void> };
  readonly events: { publish(outcome: Outcome): Promise<void> };
}

/** The service understood and said no. Asking again won't help. */
export class Refused extends Error {}

/**
 * How a service keeps its two promises, with the order id as the key:
 * 1. Doing or undoing something twice is the same as doing it once.
 * 2. After an undo, a "do" that arrives late is refused, even if nothing had been done yet.
 */
export class Ledger {
  readonly entries = new Map<string, 'done' | 'undone'>();

  do(orderId: string) {
    if (this.entries.get(orderId) === 'undone') throw new Refused('this order was undone before');
    this.entries.set(orderId, 'done');
  }

  undo(orderId: string) {
    this.entries.set(orderId, 'undone');
  }
}

/** Lets one worker at a time handle an order, and remembers how the order ended. */
export class Orders {
  private readonly claims = new Map<string, { worker: string; until: number }>();
  private readonly outcomes = new Map<string, Outcome>();

  /** Returns the outcome if the order was handled before. */
  claim(orderId: string, worker: string): Outcome | undefined {
    const claim = this.claims.get(orderId);
    if (claim && claim.worker !== worker && claim.until > Date.now())
      throw new Refused('another worker has this order');
    // The claim runs out, in case this worker dies. It has to be longer than one run can take.
    this.claims.set(orderId, { worker, until: Date.now() + 60_000 });
    return this.outcomes.get(orderId);
  }

  /** Only the worker that has the claim now can save, so a late answer from an earlier one changes nothing. */
  save(outcome: Outcome, worker: string) {
    if (this.claims.get(outcome.orderId)?.worker !== worker) throw new Refused('another worker has this order');
    this.outcomes.set(outcome.orderId, outcome);
  }
}

export class InMemory implements Services {
  private readonly table = new Orders();
  readonly started = new Ledger();
  readonly reserved = new Ledger();
  readonly charged = new Ledger();
  readonly shipped = new Ledger();
  readonly published: Outcome[] = [];

  readonly orders = {
    claim: async (orderId: string, worker: string) => this.table.claim(orderId, worker),
    start: async (orderId: string) => this.started.do(orderId),
    cancel: async (orderId: string) => this.started.undo(orderId),
    save: async (outcome: Outcome, worker: string) => this.table.save(outcome, worker),
  };
  readonly stock = {
    reserve: async (orderId: string) => this.reserved.do(orderId),
    release: async (orderId: string) => this.reserved.undo(orderId),
  };
  readonly payments = {
    charge: async (orderId: string) => this.charged.do(orderId),
    refund: async (orderId: string) => this.charged.undo(orderId),
  };
  readonly courier = {
    ship: async (orderId: string) => {
      this.shipped.do(orderId);
      return `TRACK-${orderId}`;
    },
    cancel: async (orderId: string) => this.shipped.undo(orderId),
  };
  readonly events = {
    publish: async (outcome: Outcome) => void this.published.push(outcome),
  };
}
