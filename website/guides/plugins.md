# Plugins

A plugin changes how steps run: it can make a step wait, skip it, or stop it. It goes into `createFlow`, and a step uses it with an
option of its own. To see what happens, for logs, metrics or traces, use a [hook](hooks.md), which only watches. To carry on after a
crash, give the run a [journal](saving.md).

These are recipes to copy:

| You want to                                 | You use           | Where it is                           |
| ------------------------------------------- | ----------------- | ------------------------------------- |
| call a service only so often                | a limit           | [Copy `limit.ts`](#rate-limiting)     |
| not load the same thing twice               | a cache           | [Copy `cache.ts`](#caching)           |
| let only one step touch something at a time | a lock            | [Copy `lock.ts`](#locking)            |
| stop calling a service that is down         | a circuit breaker | [Copy `breaker.ts`](#circuit-breaker) |

They are short, because well-known packages do the work. Limits, locks and circuit breakers count for one process.
The plugin API is **experimental**, so a minor version can still change it. [Extending](extending.md) explains how to write one.

Together they look like this:

```ts
const flow = createFlow({
  timeout: 2000,
  plugins: { cache: caching(new Keyv({ ttl: 60_000 })), lock: locks(), limit: limits() },
});

const withdraw = flow('withdraw', async (request: Withdrawal, { run }) => {
  const rate = await run(loadRate, request.currency, { cache: (currency) => currency, limit: () => tenPerSecond });
  return run(changeBalance, { ...request, rate }, { lock: ({ account }) => account });
});
```

## Rate limiting

Each try waits for its turn, and the wait doesn't use up its time limit.

```ts limit.ts
import type { Plugin } from '@flow-wing/core';

/** Calls `work` when it is its turn. */
export type Limit = <Out>(work: () => Promise<Out>) => Promise<Out>;

export const limits = (): Plugin<Limit> => ({
  priority: 100,
  attempt: (limit, step) => limit(() => step.execute()),
});
```

The plugin doesn't decide whose turn it is. That is the work of [p-throttle](https://github.com/sindresorhus/p-throttle) for calls
per second, and of [p-limit](https://github.com/sindresorhus/p-limit) for calls at the same time. Make one limit for each service, and
give it to every step that calls the service:

```ts
const tenPerSecond: Limit = pThrottle({ limit: 10, interval: 1000 })((work) => work());
const twoAtOnce: Limit = pLimit(2);

await run(loadRate, currency, { limit: () => tenPerSecond });
```

> [!TIP]
> Take the number from the service you protect, not from your own traffic: the connection pool of a database, or the calls per second
> that an API allows. The limit counts in one process, so several servers share that number: with 100 connections and 5 servers, each
> one gets 20.

## Caching

A step with the same key gets the saved output and doesn't run. [Keyv](https://keyv.org) keeps it in memory, in Redis or in a
database:

```ts cache.ts
import type { Keyv } from 'keyv';
import type { Plugin } from '@flow-wing/core';

export const caching = (store: Keyv): Plugin<string> => ({
  priority: 300,
  skipUndo: true, // an undo must really run
  async run(key, step) {
    const saved = await store.get(key);
    if (saved !== undefined) return step.resolveWith(saved);
    const output = await step.execute();
    await store.set(key, output);
    return output;
  },
});
```

All steps share the keys, so start a key with what it is for, such as `rate:EUR`. Cache what you read, and never a payment. Steps
that ask for the same key at the same moment all run, because nothing is saved yet.

## Locking

Steps with the same lock run one after the other. Here that is one withdrawal at a time for each account.

```ts lock.ts
import type { Plugin } from '@flow-wing/core';

export const locks = (): Plugin<string> => {
  const lastInLine = new Map<string, Promise<unknown>>();
  return {
    priority: 200,
    async run(name, step) {
      const previous = lastInLine.get(name);
      const { promise: released, resolve: release } = Promise.withResolvers<void>();
      lastInLine.set(name, released);
      try {
        await previous;
        return await step.execute();
      } finally {
        // After a timeout the step may still be working. The next one waits for its end
        void Promise.all([previous, step.waitUntilEnded()]).then(() => {
          release();
          if (lastInLine.get(name) === released) lastInLine.delete(name);
        });
      }
    },
  };
};
```

A step that doesn't stop at its timeout keeps the lock until it ends, but at most for the same time again. So pass the `signal` of the
step on, so that it really stops. The undo of a step takes the same lock.

> [!WARNING]
> This lock works inside one process.

If your app runs on several servers, the lock has to be
in something they share. A package for Postgres is [planned](https://github.com/milsosa/flow-wing/issues/80) and not written yet.

## Circuit breaker

When a service fails five times in a row, the next calls fail at once for ten seconds, and the service gets time to recover.
[cockatiel](https://github.com/connor4312/cockatiel) counts the failures:

```ts breaker.ts
import type { CircuitBreakerPolicy } from 'cockatiel';
import type { Plugin } from '@flow-wing/core';

export const breakers = (): Plugin<CircuitBreakerPolicy> => ({
  async attempt(breaker, step) {
    const result = await breaker.execute(async () => {
      try {
        return { output: await step.execute() };
      } catch (error) {
        if (step.signal.aborted) return { error }; // cancelled: the service did nothing wrong
        throw error;
      }
    });
    if ('error' in result) throw result.error;
    return result.output;
  },
});
```

```ts
const payments = circuitBreaker(handleAll, { halfOpenAfter: 10_000, breaker: new ConsecutiveBreaker(5) });

await run(chargeCard, order, { breaker: payments });
```
