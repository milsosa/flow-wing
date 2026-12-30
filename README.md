# Flow-wing [![Build Status](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml/badge.svg)](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml)

> Composable async flows that are resilient, undoable, cancellable and traceable

A web shop holds a flight and a hotel while the customer waits. A slow airline must not keep them waiting, and nothing may
stay held if the hotel is full or the customer closes the page:

```ts
import { all, each, flow, retry, settle, timeout } from 'flow-wing';

const findFlight = flow<string>('findFlight')
  .pipe(listAirlines)
  .pipe(each(settle(timeout(askAirline, 200)))) // too slow? leave it out
  .pipe('cheapest', pickCheapest);

const findHotel = retry(timeout(askHotels, 200), { attempts: 2 });

const holdOffer = flow<Offer>('holdOffer').also(hold, { undo: release });

const holdTrip = flow<string>('holdTrip')
  .pipe('find', all({ flight: findFlight, hotel: findHotel }))
  .pipe('choose', ({ flight, hotel }) => [flight, hotel])
  .also('hold', each(holdOffer)); // one can't be held? release the other

const offers = await holdTrip('Lisbon', { signal }); // aborted when the customer leaves
```

This is what it does when the hotel is full, with each line of code above the calls it makes:

![The flight and the hotel are searched at once. Then both are held, the hotel turns out to be full, and the flight is released](docs/hold-trip.svg)

Run it with a real web server: [examples/hold-trip.ts](examples/hold-trip.ts).

A **step** is any function, such as `askHotels`. A **flow** is an async function made of steps, so a flow can be a step of
another flow. That is the whole model. There are no dependencies.

What you get:

- **Composable.** Everything is a step: a function, a retry, a whole flow. So anything fits inside anything:
  `each(settle(retry(timeout(sendInvite, 2000), { attempts: 3 })))`
- **Resilient.** Try again only when it's worth it, limit the time, or turn a failure into a value and carry on:
  `retry(callBank, { attempts: 3, shouldRetry: ({ cause }) => cause instanceof BankTimeout })`
- **Undoable.** Say how to undo a step right beside it. If a later step fails, the undos run, newest first:
  `.also(chargeCard, { undo: refundCard })`
- **Cancellable.** One signal reaches every step, so nothing new starts, and the undos run:
  `placeOrder(order, { signal })`
- **Traceable.** Every step has a name, and errors, logs, traces and metrics all use it. Start with your console, and swap in
  `openTelemetry()` for production: `placeOrder(order, { hooks: logTo(console) })`
- **Typed.** Each step knows what the one before it returned: after `.pipe(all({ user: loadUser, plan: loadPlan }))`, the next
  step gets `{ user, plan }`.

They also work together, which is the hard part to write by hand: a retry stops when the customer leaves, and a charge that
timed out is still refunded.

An error names the step that failed, `holdTrip > hold > [1] > hold: the hotel is full`, even where a stack trace gets cut off.
The original error, with its stack, is in `cause`.

For two or three simple steps, plain `await` is enough.

![Nine ways to use flow-wing: compose, do different things at once, do one thing to every item, branch, retry, handle errors, limit the time, watch every step, and roll back](docs/patterns.svg)

## Install

```bash
npm install flow-wing
```

It needs Node 22.12 or later.

## Flows

`flow<Input, Context>(name)` starts an empty flow, and `.pipe(step)` adds a step that gets the previous output. It returns a
new flow and leaves the old one alone, so you can branch from a common start.

```ts
const signup = flow<string, { db: Db }>('signup')
  .pipe(parseEmail)
  .pipe('create user', (email, { context }) => context.db.createUser(email));

const user = await signup('jane@example.com', { context: { db } });
```

![Three steps, one after the other: each one gets the answer of the one before it](docs/motion/pipe.svg)

A step is called as `step(input, scope)`. `scope` has:

|                    |                                                                                      |
| ------------------ | ------------------------------------------------------------------------------------ |
| `context`          | the value the caller passed as `context`                                             |
| `signal`           | an `AbortSignal`, to pass on to `fetch` and friends                                  |
| `path`             | where the step sits, such as `['signup', 'create user']`                             |
| `run(step, input)` | calls another step from inside this one, see [Choosing a branch](#choosing-a-branch) |

Steps are labelled by function name. Minifiers change those, so pass a name, `.pipe('create user', fn)`,
when the label matters.

### `.also()`: run a step, ignore its output

Some steps are there for what they do, not for what they return: reserve stock, charge a card, send an email. `.also(step)` runs
one, and then hands the **same input** to the next step:

```ts
const placeOrder = flow<Order>('placeOrder')
  .also(reserveStock) // gets the order
  .also(chargeCard) // gets the order too, not what reserveStock returned
  .pipe(shipParcel) // also gets the order, and returns a tracking code
  .pipe(sendTracking); // gets the tracking code
```

With only `.pipe()`, every step would have to return the order just to pass it on:

```ts
.pipe(async (order) => {
  await reserveStock(order);
  return order;
})
```

|                    | `.pipe(step)`             | `.also(step)`               |
| ------------------ | ------------------------- | --------------------------- |
| The step gets      | the value so far          | the value so far            |
| The next step gets | what this one returned    | the same value this one got |
| Use it to          | turn a value into another | make something happen       |

Everything else is the same. The flow waits for the step, and if it fails, the flow fails. It takes a name and an `undo`, and
hooks still see what it returned. If a failure shouldn't stop the flow, use `.also(settle(sendEmail))`.

It passes on the same object, not a copy, so a step that changes its input changes it for the next steps too.

## Running steps together

```ts
all({ user: loadUser, posts: loadPosts }); // same input to each, gives { user, posts }
each(loadUser, { concurrency: 5 }); // one call per item of an array, keeps the order
```

![all: three steps start at once, and the next step waits for the slowest](docs/motion/all.svg)

![each: five items, two at a time](docs/motion/each.svg)

The first failure rejects the flow straight away and aborts the others.

## Failures

A flow rejects with a `FlowError`, which has `path` and `cause`. To carry on instead, wrap a step in `settle`:

```ts
each(settle(sendInvite)); // gives { ok: true, value } or { ok: false, error } for each item
```

## Retrying

```ts
import { isMatching, P } from 'ts-pattern';

retry(callBank, {
  attempts: 3, // counting the first
  delay: (failures) => failures * 200, // or a number, in milliseconds
  shouldRetry: isMatching({ cause: P.instanceOf(BankTimeout) }), // or any function of the FlowError
});
```

`shouldRetry` decides whether a failure is worth another try, so a declined card can fail at once while a timeout gets three
chances. Without it, every failure is retried. `retry` takes a whole flow too, and then runs it from its start. It gives up if an undo of the flow failed, because another try could charge the card twice.

## Cancelling

```ts
await signup(email, { context, signal: AbortSignal.timeout(5000) });
```

The flow rejects at once, or as soon as it has [rolled back](#rolling-back), and the error names the step that was running. JavaScript can't stop a function from outside,
so that step carries on in the background unless it uses `signal`. Pass it on wherever you can, as in
`fetch(url, { signal })`.

To limit one step instead of the whole flow, wrap it in `timeout`. The rest of the flow can then retry or carry on:

```ts
retry(timeout(callBank, 2000), { attempts: 3 });
```

![retry and timeout: one try takes too long, one fails, and the third works](docs/motion/retry.svg)

## Rolling back

```ts
const placeOrder = flow<Order>('placeOrder')
  .pipe('reserve', reserveStock, { undo: releaseStock })
  .pipe('charge', chargeCard, { undo: retry(timeout(refundCard, 5000), { attempts: 3 }) })
  .pipe('ship', ship);
```

If shipping fails, or the run is cancelled, the flow refunds the card, releases the stock, and only then rejects. This is
known as a saga.

![Shipping fails, so the card is refunded, and then the stock is released](docs/motion/rollback.svg)

- An undo gets the step's input, and `scope` with the step's `output`.
- **It also runs for the step that failed**, because a charge that timed out may still have gone through. So it must be
  safe to run when there is nothing to undo. To stop a late charge, cancel it by an id of your own, such as the order's.
- The flow waits for its undos, even when it's cancelled. Give them a `timeout`, or one that never answers holds it forever.
- An undo that fails doesn't stop the others. The error lists it in `undoErrors`: that work is still there, so tell someone.
- A flow inside another one is undone too if the outer one fails later, unless you give it an `undo` of its own.
- The list of undos is in memory. It doesn't survive a crash of the process, unless the run is [durable](#engines-decide-how-steps-run).

`undo` is for failures. To clean up in any case, such as closing a file or releasing a lock, use JavaScript's own `await using`
in a step, and `run` the steps that need it:

```ts
.pipe('with lock', async (order, { run }) => {
  await using lock = await getLock(order.id); // released when this step ends, whether it worked or not
  return await run(placeOrder, order);
})
```

TypeScript compiles this for older versions of Node. Without TypeScript, it needs Node 24.

If your process can crash and start again, use one undo for the whole flow, because a new run doesn't know which steps the
old one finished. [The order example](examples/README.md#orders) shows how, and is tested against thousands of
combinations of failures.

## Watching a run

`logTo(console)` logs a line for every step when it ends. Any logger with `info` and `error` works, such as pino:

```ts
await placeOrder(order, { hooks: logTo(console) });
```

```
ok        placeOrder > reserveStock (12 ms)
failed    placeOrder > chargeCard (85 ms): card declined
ok        placeOrder > undo reserveStock (9 ms)
failed    placeOrder (107 ms)
```

It is a small [hook](src/log-to.ts). You can write your own, which is told when a step starts and ends. Nested steps, undos and
the flow itself are included:

```ts
const log: Hooks = {
  onEnd: ({ path, kind }, { ok, ms }) => console.log(ok ? 'ok' : 'failed', kind, path.join(' > '), ms),
};

await placeOrder(order, { hooks: log });
```

- `onStart(step)` gets the step's `name`, its `path`, the `input`, and the `kind`, which is `step` or `undo`.
- `onEnd(step, result)` gets the same `step` object, and `{ ok: true, value, ms }` or `{ ok: false, error, ms }`.
- `when(step)` chooses the steps that the hooks are told about. Without it, they are told about every step.
- Hooks only watch. They can't change, delay or fail a step, so a flow does the same with or without them.
- A hook that throws is a bug in the hook. It surfaces as an uncaught exception, which **stops the process** unless you handle
  those. If that's too strict for your logger, catch its errors in the hook.
- `runInside(step, call)` is for tools that keep track of what is running, such as tracing with `AsyncLocalStorage`. Most hooks
  don't need it.
- `retry`, `timeout` and `settle` aren't steps of their own, so a step that needed three tries is reported once. To log each
  failed try, do it in `when`.

### Different hooks for different steps

```ts
const hooks = [
  log, // every step
  { when: ({ name }) => name === 'chargeCard', onEnd: alertOnDecline }, // one step
  { ...openTelemetry(), when: ({ path }) => path.length <= 2 }, // the flow and its own steps, nothing deeper
];
```

### What to log where

Use a hook for what is the same for every step: that it ran, how long it took, whether it failed. Log inside a step what only
that step knows, with a logger from `context`:

```ts
const chargeCard = async (order: Order, { context }: Scope<Services>) => {
  const answer = await context.bank.charge(order);
  context.log.info({ orderId: order.id, bankCode: answer.code }, 'charged');
};

await placeOrder(order, { context, hooks: [log, openTelemetry()] }); // one hook, or several
```

![One order whose card is declined, as seen in the logs, in a trace, and in metrics](docs/watching.svg)

### OpenTelemetry

If your app already uses [OpenTelemetry](https://opentelemetry.io/docs/languages/js/getting-started/nodejs/), pass the
hooks from `flow-wing/otel`. They need `@opentelemetry/api`, which such an app has:

```ts
import { openTelemetry } from 'flow-wing/otel';

await placeOrder(order, { hooks: openTelemetry() });
```

This measures every step the way you would measure an API endpoint:

- **Metrics:** `flow.step.duration` records how long each step takes, in seconds. The same metric counts the calls, and the
  failures by `error.type`, so you can chart the rate, the errors and the 95th percentile of any step, and set alerts on them.
  A failure that `settle` turned into a value counts too, with `flow.handled` set, so that alerts can leave it out.
- **Traces:** every step becomes a span, nested like the steps are.

To name spans your way, pass `openTelemetry({ spanName: ({ path }) => path.join('.') })`.

Sampling is up to your OpenTelemetry setup. A sampler can decide by step, because it gets the step's path as `flow.step`. To
keep every trace that has a failure, use tail sampling in the collector, because a failure is only known at the end. The
metrics count every call, sampled or not.

What a step calls, such as an instrumented `fetch` or database client, shows up inside its span. A failed step has the
error's message. Inputs and outputs are left out, because they may be private. From there the data goes wherever your app
sends it, such as Prometheus, Grafana, Honeycomb or Datadog.

## Choosing a branch

Inside a step, `run(step, input)` runs another step or flow with the same context, signal and path. It fits
[ts-pattern](https://github.com/gvergnaud/ts-pattern), which you install separately:

```ts
import { match, P } from 'ts-pattern';

const pay = flow<Payment>('pay').pipe('route', (payment, { run }) =>
  match(payment)
    .with({ type: 'card' }, (card) => run(chargeCard, card))
    .with({ type: 'transfer', amount: P.number.gt(1000) }, (transfer) => run(review, transfer))
    .with({ type: 'transfer', iban: P.select() }, async (iban) => `debited ${iban}`)
    .with({ type: 'voucher', code: P.select() }, (code) => `used ${code}`)
    .exhaustive(),
);
```

A payment type with no branch is a compile error, and so is sending one to a flow that doesn't accept it. If a card fails,
the error names the branch: `pay > route > chargeCard > authorize: no funds`.

Failures can be matched too:

```ts
flow<Payment>('checkout')
  .pipe(settle(pay))
  .pipe((result) =>
    match(result)
      .with({ ok: true, value: P.select() }, (message) => message)
      .with({ error: { cause: P.instanceOf(CardDeclined) } }, () => 'try another card')
      .with({ ok: false }, ({ error }) => {
        throw error;
      })
      .exhaustive(),
  );
```

`run` knows nothing about ts-pattern, so `if`, `switch` and other matchers work as well.

Steps started with `run` end with the step that started them. If it fails, or returns without waiting for them, they are cancelled
and undone. So the loser of a `Promise.race` doesn't carry on, and `Promise.all` works as you'd hope:

```ts
Promise.all([run(loadUser, id), run(loadPosts, id)]); // if one fails, the other is cancelled
```

## All of it together

Every piece takes a step and gives back a step, so they combine freely: `each(settle(retry(loadUser, { attempts: 3 })))`
loads many users, tries each up to three times, and reports the ones that still fail.

This is [examples/checkout.ts](examples/checkout.ts), which uses most of them:

![The checkout example: check the stock and add up at once, branch on the payment, and turn every failure into an answer for the customer](docs/checkout.svg)

## Extending it

There are three ways to add something from outside, and each has one job:

| To                         | Use         | Given to    | It can                                                  |
| -------------------------- | ----------- | ----------- | ------------------------------------------------------- |
| see what happens           | `hooks`     | a run       | only watch. See [Watching a run](#watching-a-run)       |
| change how one step runs   | `wrap`      | one step    | run it later, again or not at all, or change its answer |
| change how every step runs | an `engine` | a whole run | answer from somewhere else, such as a database          |

They keep flow-wing small: caching, rate limits and circuit breakers belong in your code or in other libraries.

### `wrap` changes one step

`settle`, `retry` and `timeout` are made with `wrap`, so yours can do what they do:

```ts
import { wrap, type Step } from 'flow-wing';

const cached = <Out>(step: Step<string, Out>, cache: Map<string, Awaited<Out>>) =>
  wrap(step, async (key, scope, call) => {
    if (!cache.has(key)) cache.set(key, await call());
    return cache.get(key)!;
  });

flow<string>().pipe(cached(loadUser, users)); // still called "loadUser" in errors, logs and traces
```

`call()` runs the step with its input. Cancelling, undoing and nested steps keep working through it.

### Engines decide how steps run

An engine is one function that gets every step of a run, with nested steps and undos included:

```ts
const engine: Engine = {
  run: (step, execute) => execute(), // or return an answer without running the step
};

await placeOrder(order, { engine });
```

A run has one engine at most, so you never have to work out in which order several of them apply.

This is enough to build **durable flows**, which carry on after a crash. [examples/durable](examples/README.md#durable-flows)
is a prototype that saves every answer, with adapters for memory and SQLite. It isn't part of the package:

![The process dies while shipping. A new one finds the saved answers, and only ships](docs/motion/durable.svg)

## Development

`npm test`, `npm run typecheck` and `npm run lint` check the source. `npm run test:package` builds the package, installs it
into an empty project and uses it from there.

`npm run pictures` draws the animations and the order table in `docs` again, from real runs. The tests fail when they no
longer match the code. What draws them is in [scripts/pictures](scripts/pictures).

Version 3 is a rewrite. If you used version 2, see [MIGRATION.md](MIGRATION.md).
