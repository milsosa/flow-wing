import { DatabaseSync } from 'node:sqlite';
import { circuitBreaker, ConsecutiveBreaker, handleAll } from 'cockatiel';
import { createFlow, createRunner, logTo, type Scope } from '@flow-wing/core';
import { Keyv } from 'keyv';
import pLimit from 'p-limit';
import pThrottle from 'p-throttle';
import { pino } from 'pino';
import { breakers } from './breaker.ts';
import { caching } from './cache.ts';
import { limits, type Limit } from './limit.ts';
import { measure } from './measure.ts';
import { locks } from './lock.ts';
import { saveIn } from './save.ts';

interface Withdrawal {
  account: string;
  currency: string;
  amount: number;
}
interface Order {
  id: string;
}
declare const loadRate: (currency: string, scope: Scope) => Promise<number>;
declare const changeBalance: (change: Withdrawal & { rate: number }) => Promise<void>;
declare const chargeCard: (order: Order) => Promise<void>;
declare const order: Order;
declare const currency: string;
declare const db: DatabaseSync;
declare const tenPerSecond: Limit;
const app = createFlow({ plugins: { limit: limits(), breaker: breakers() } });
declare const run: typeof app extends never
  ? never
  : import('@flow-wing/core').FlowScope<
      {},
      { limit: ReturnType<typeof limits>; breaker: ReturnType<typeof breakers> }
    >['run'];
const placeOrder = createFlow()('placeOrder', async (_: Order) => {});
