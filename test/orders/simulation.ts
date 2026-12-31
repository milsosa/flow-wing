// Runs one order through a world where chosen calls go wrong, then looks at what is left behind.
import { vi } from 'vitest';
import { onOrderPlaced } from '../../examples/orders/order.ts';
import { InMemory, Refused } from '../../examples/orders/services.ts';
import type { Services } from '../../examples/orders/services.ts';

export const calls = [
  'claim order',
  'start order',
  'reserve stock',
  'charge card',
  'ship parcel',
  'save outcome',
  'publish event',
  'cancel order',
  'cancel parcel',
  'refund card',
  'release stock',
] as const;
export type Call = (typeof calls)[number];

export const failures = [
  'refused',
  'error',
  'done, then error',
  'no answer',
  'done, no answer',
  'done too late',
  'crash before',
  'crash after',
] as const;
export type Failure = (typeof failures)[number];

export interface Fault {
  readonly call: Call;
  readonly failure: Failure;
  /** `outage`: down for the first minute. `later`: works the first time, then goes down for good. */
  readonly times: 'once' | 'outage' | 'later' | 'always';
}

export interface Scenario {
  readonly faults: readonly Fault[];
  /** The broker delivers the message to two workers at once. */
  readonly duplicate?: boolean;
  /** How long after the caller gave up a 'done too late' call takes effect, in milliseconds. */
  readonly lateBy?: number;
}

export type Result = 'shipped' | 'rejected' | 'needs attention';

const never = () => new Promise<never>(() => {});

const allFaults = calls.flatMap((call) =>
  failures.flatMap((failure): Fault[] => {
    // Only a business decision can be refused, and it doesn't change. A process crashes once, and is replaced.
    if (failure === 'refused') {
      const canRefuse = ['reserve stock', 'charge card', 'ship parcel', 'cancel parcel', 'refund card'].includes(call);
      return canRefuse ? [{ call, failure, times: 'always' }] : [];
    }
    if (failure.startsWith('crash')) return [{ call, failure, times: 'once' }];
    return (['once', 'outage', 'later', 'always'] as const).map((times) => ({ call, failure, times }));
  }),
);
export const faults: readonly Fault[] = allFaults;

/** Undos only run when the order fails, so to test them the courier refuses the parcel first. */
const undos: readonly Call[] = ['cancel order', 'cancel parcel', 'refund card', 'release stock'];
const courierRefusal: Fault = { call: 'ship parcel', failure: 'refused', times: 'always' };
const withReasonToUndo = (...chosen: Fault[]) =>
  chosen.every(({ call }) => undos.includes(call)) ? [courierRefusal, ...chosen] : chosen;

export const singleFaults = faults.map((fault) => ({ fault, faults: withReasonToUndo(fault) }));
export const faultPairs = faults.flatMap((a, i) =>
  faults.slice(i + 1).map((b) => ({ pair: [a, b] as const, faults: withReasonToUndo(a, b) })),
);

/** Time is simulated, so an hour of waiting for a dead service takes no time at all. */
export async function simulateAll<S extends Scenario>(scenarios: readonly S[]) {
  vi.useFakeTimers();
  vi.spyOn(Math, 'random').mockReturnValue(0.5);
  try {
    const results: (S & { result: Result })[] = [];
    for (const scenario of scenarios) results.push({ ...scenario, result: await simulate(scenario) });
    return results;
  } finally {
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
}

/** Resolves to how the order ended, or throws if the world is left in a state that nobody was told about. */
async function simulate({ faults, duplicate = false, lateBy = 15_000 }: Scenario): Promise<Result> {
  const world = new InMemory();
  const usedFaults = new Set<Fault>();
  const callCounts = new Map<Call, number>();
  const start = Date.now();
  const isDown: Record<Fault['times'], (fault: Fault, count: number) => boolean> = {
    once: (fault) => !usedFaults.has(fault),
    outage: () => Date.now() - start < 60_000,
    later: (_, count) => count > 1,
    always: () => true,
  };
  let deadLetters = 0;

  /** The services as one process sees them. */
  const connect = (crash: () => void): Services => {
    let dead = false;
    const withFaults =
      <Args extends unknown[], Out>(call: Call, work: (...args: Args) => Promise<Out>) =>
      async (...args: Args): Promise<Out> => {
        if (dead) return never();
        const count = (callCounts.get(call) ?? 0) + 1;
        callCounts.set(call, count);
        const fault = faults.find((f) => f.call === call && isDown[f.times](f, count));
        if (!fault) return work(...args);
        usedFaults.add(fault);
        const die = () => {
          dead = true;
          crash();
          return never();
        };
        switch (fault.failure) {
          case 'refused':
            throw new Refused('no');
          case 'error':
            throw new Error('connection refused');
          case 'done, then error':
            await work(...args);
            throw new Error('connection lost');
          case 'no answer':
            return never();
          case 'done, no answer':
            await work(...args);
            return never();
          case 'done too late':
            setTimeout(() => void work(...args).catch(() => {}), lateBy);
            return never();
          case 'crash before':
            return die();
          case 'crash after':
            await work(...args);
            return die();
        }
      };
    return {
      orders: {
        claim: withFaults('claim order', world.orders.claim),
        start: withFaults('start order', world.orders.start),
        cancel: withFaults('cancel order', world.orders.cancel),
        save: withFaults('save outcome', world.orders.save),
      },
      stock: {
        reserve: withFaults('reserve stock', world.stock.reserve),
        release: withFaults('release stock', world.stock.release),
      },
      bank: {
        charge: withFaults('charge card', world.bank.charge),
        refund: withFaults('refund card', world.bank.refund),
      },
      courier: {
        ship: withFaults('ship parcel', world.courier.ship),
        cancel: withFaults('cancel parcel', world.courier.cancel),
      },
      events: { publish: withFaults('publish event', world.events.publish) },
    };
  };

  /** A broker: delivers the message again, waiting longer each time, then gives up and raises an alarm. */
  const deliver = async (copy: string) => {
    for (let delivery = 1; delivery <= 8; delivery++) {
      let crash = () => {};
      const crashed = new Promise<never>((_, reject) => {
        crash = () => reject(new Error('crashed'));
      });
      const context = connect(() => crash());
      const handled = onOrderPlaced({ id: '42' }, { context: { ...context, worker: `${copy}${delivery}` } });
      try {
        return await Promise.race([handled, crashed]);
      } catch {
        await new Promise((resolve) => setTimeout(resolve, 20_000 * delivery));
      }
    }
    deadLetters++;
  };

  const done = Promise.all(duplicate ? [deliver('a'), deliver('b')] : [deliver('a')]);
  await vi.runAllTimersAsync();
  await done;

  const isDone = (ledger: InMemory['reserved']) => ledger.entries.get('42') === 'done';
  const state = { reserved: isDone(world.reserved), charged: isDone(world.charged), shipped: isDone(world.shipped) };
  const publishedTypes = new Set(world.published.map(({ type }) => type));
  const problem = (text: string) =>
    new Error(
      `${text}: ${JSON.stringify({ faults, duplicate, lateBy, state, told: [...publishedTypes], deadLetters })}`,
    );

  // Whatever was published has to be true.
  if (publishedTypes.size > 1) throw problem('Published contradicting events');
  if (publishedTypes.has('OrderShipped') && !(state.reserved && state.charged && state.shipped)) {
    throw problem('Said shipped, but it is not');
  }
  if (publishedTypes.has('OrderRejected') && (state.reserved || state.charged || state.shipped)) {
    throw problem('Said rejected, but something is left');
  }

  if (deadLetters > 0 || publishedTypes.has('OrderNeedsAttention')) {
    // Asking a person for help is only fine when something stays broken.
    if (faults.every(({ times }) => times === 'once' || times === 'outage'))
      throw problem('Gave up on a temporary failure');
    return 'needs attention';
  }
  if (publishedTypes.has('OrderShipped')) return 'shipped';
  if (publishedTypes.has('OrderRejected')) return 'rejected';
  throw problem('Nobody was told how the order ended');
}
