// The services that the flows call, such as payments. They live in the process of the tests, so they outlive each crash of the app,
// and they can kill the app at any point, which knows nothing about it.
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

export type KillPoint = `${'before' | 'after'} ${string}`;

/**
 * How many milliseconds a service takes. The room is there before the seat, which is asked for first, so the steps of a trip don't end in the
 * order in which they start. And the flight is booked by the time that the hotel has no breakfast.
 */
const times: Record<string, number> = { seat: 60, breakfast: 300 };

/** What should happen to one run. */
export interface Plan {
  /** The service that says no, each time. */
  readonly refuses?: string;
  /** It says no only until the app was killed. */
  readonly recovers?: boolean;
  /** Kills the app once at each, `before` the service does the work or `after` it, when the app doesn't know yet. */
  readonly killAt?: readonly KillPoint[];
  /** The service that takes a second. */
  readonly slow?: string;
}

export class World {
  readonly calls: { run: string; what: string; at: number }[] = [];
  /** Also the calls that are not done yet. */
  readonly asked: string[] = [];
  /** Runs that were told to stop. The app asks for it when it runs a flow. */
  readonly cancelled = new Set<string>();
  /** Kills the app. Set by the tests. */
  killApp: (run: string) => void = () => {};
  private readonly plans = new Map<string, Plan>();
  private readonly killed = new Set<string>();
  private readonly server = createServer((request, response) => {
    const url = new URL(request.url ?? '', 'http://world');
    const run = url.searchParams.get('run') ?? '';
    const what = url.searchParams.get('what') ?? '';
    void (async () => {
      if (url.pathname === '/cancelled') return response.end(JSON.stringify(this.cancelled.has(run)));
      const { refuses, recovers, killAt = [], slow } = this.plans.get(run) ?? {};
      if (this.killOnce(run, `before ${what}`, killAt)) return;
      this.asked.push(`${run} ${what}`);
      await sleep(what === slow ? 1000 : (times[what] ?? 5));
      this.calls.push({ run, what, at: Date.now() });
      if (this.killOnce(run, `after ${what}`, killAt)) return;
      const no = what === refuses && !(recovers && this.deathsOf(run));
      response.statusCode = no ? 409 : 200;
      response.end(no ? `no ${what}` : `${what} ok`);
    })();
  });

  plan(run: string, plan: Plan) {
    this.plans.set(run, plan);
  }

  callsOf = (run: string) => this.calls.filter((call) => call.run === run).map(({ what }) => what);
  deathsOf = (run: string) => [...this.killed].filter((death) => death.startsWith(`${run} `)).length;

  async open(): Promise<string> {
    await new Promise<void>((resolve) => this.server.listen(0, '127.0.0.1', resolve));
    return `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  close() {
    this.server.closeAllConnections();
    this.server.close();
  }

  private killOnce(run: string, point: KillPoint, points: readonly KillPoint[]): boolean {
    if (!points.includes(point) || this.killed.has(`${run} ${point}`)) return false;
    this.killed.add(`${run} ${point}`);
    this.killApp(run);
    return true;
  }
}
