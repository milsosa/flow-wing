![The flow-wing logo, a wing](docs/pictures/logo.svg)

# flow-wing [![Build Status](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml/badge.svg)](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml)

> Composable async flows for TypeScript. Retry, time out, cancel, undo and trace any step. No dependencies.

Most of what an application does is a flow: load this, check that, save it, tell someone. With flow-wing you write it as if
everything works, and say beside a step what it needs when something doesn't:

<!-- docs/samples/readme/set-once.ts -->

```ts
// Set once: every step of the flows made with it gets a time limit and retries
const flow = createFlow({ timeout: 2000, retry: { attempts: 3 } });

const sendInvoice = flow('sendInvoice', async (order: Order, { run }) => {
  const customer = await run(loadCustomer, order);
  const pdf = await run(createPdf, { order, customer }, { timeout: 10_000 }); // needs more time
  await run(sendEmail, { to: customer.email, pdf }, { retry: false }); // the customer should get one email
});

// Set once too: every run is logged
const runner = createRunner({ hooks: logTo(console) });
await runner.run(sendInvoice, order);
```

A **step** is any function, such as `loadCustomer`. A **flow** is an async function that calls its steps with `run`.
Everything else in it is ordinary code.

```bash
npm install @flow-wing/core # version 3 is in beta, so its API can still change
```

Needs Node 22.12 or later (22.18+ to run `.ts` files directly, as in [Try it](#try-it)), and works in the browser too.

## The vision

AI has made software cheaper to write, but the services it depends on still fail. Protecting it from those failures, and recovering
from them, has to be a goal, not an afterthought. AI can write the code for that too, just not always with the right abstractions.

- **You write the happy path.** Time limits, retries, undo and cancelling come with flow-wing, so you don't build and maintain your
  own helpers for them. You say beside a step what it needs, and your flow becomes robust with little extra code.
- **You extend a step without changing it.** Hooks let you log, measure and trace every step. Plugins give steps options of your own,
  such as a cache or a lock. To carry on after a crash, plug in a journal that saves what each step did.
- **Good abstractions compose.** In flow-wing, a step is a plain function, and a flow can be a step of another flow. Retries, time
  limits, cancelling and undo sit beside your happy path, not inside it.

What stays with you are the decisions that only you can make: how long is too long, whether a step is safe to repeat, and how to
undo it.

## Where it fits

Use it **inside one process**, where one piece of work makes several calls that can fail or hang: a web request that asks a few
services, a background job, a script, or the handler of one message from a queue.

It makes that work reliable, but it doesn't replace the architecture between your services. Calling a few of them from one flow is
fine. If they should keep working while another one is down, or if several react to the same event, let them talk through events or
a queue. A flow then fits inside each handler.

It fits code that you already have:

- **Your code stays as it is.** Steps are the functions you already have, so they work and can be tested without flow-wing, and errors are thrown and caught as usual.
- **Protection is set once.** A step that differs says so where it is called.
- **You can start with one flow.** There are no dependencies to add, and the rest of the application doesn't change:
  see [From plain code to a flow](docs/from-plain-code.md).
- **The same flow runs in more than one place:** in plain Node.js, in a test, or on a platform that saves its steps.

Something else is a better fit when:

- **Two or three simple steps are enough.** Use plain `await`.
- **All the writes go to one database.** Use a transaction.

If the work has to survive a crash, or waits for days, run the flow on a platform that saves its steps, such as Cloudflare Workflows
or DBOS. The flow stays the same: see [Carrying on after a crash](docs/saving.md).

## In practice

A web shop reserves a flight and a hotel while the customer waits. A slow airline must not keep them waiting, and nothing may
stay reserved if the hotel is full or the customer closes the page:

<!-- docs/samples/readme/reserve-trip.ts -->

```ts
import { asResult, each, flow, withUndo } from '@flow-wing/core';

const findFlight = flow('findFlight', async (city: string, { run }) => {
  const airlines = await run(listAirlines, city);
  const answers = await run(each(asResult(askAirline), { timeout: 200 }), airlines); // too slow? leave it out
  return pickCheapest(answers);
});

const reserveOffer = withUndo(reserve, release);

const reserveTrip = flow('reserveTrip', async (city: string, { run }) => {
  const [flight, hotel] = await Promise.all([
    run(findFlight, city),
    run(askHotels, city, { timeout: 200, retry: { attempts: 2 } }),
  ]);
  await run(each(reserveOffer), [flight, hotel]); // one can't be reserved? release the other
  return [flight, hotel];
});

const offers = await reserveTrip('Lisbon', { signal }); // aborted when the customer leaves
```

`reserve`, `release` and the others are plain functions that call a service. Each search gives its offers new ids, so that a release
never touches what another customer has reserved. This is what the flow does when the hotel is full, with each line of code above
the calls it makes:

![The flight and the hotel are searched at once. Then both are reserved, the hotel turns out to be full, and the flight is released](docs/pictures/reserve-trip.svg)

<!-- website: watch-the-trip.md -->

Run it with a real web server: [examples/reserve-trip.ts](examples/reserve-trip.ts).

<!-- /website -->

## Try it

<!-- website: first-run.md -->

Save this as `invoice.ts`, and run it with `node invoice.ts`:

<!-- docs/samples/readme/try-it.ts -->

```ts
import { setTimeout as sleep } from 'node:timers/promises';
import { asResult, createFlow, createRunner, logTo, type Scope } from '@flow-wing/core';

interface Order {
  id: number;
  email: string;
}

// The services: one fails the first time, and one is too slow
let calls = 0;
const loadCustomer = async ({ email }: Order) => ({ name: 'Jane', email });
const loadTaxRate = async () => {
  if (++calls === 1) throw new Error('busy');
  return 0.19;
};
const loadLogo = (_: Order, { signal }: Scope) => sleep(5000, 'logo.png', { signal });
const sendEmail = async ({ to, text }: { to: string; text: string }) => console.log(`To ${to}: ${text}`);

const flow = createFlow({ timeout: 1000, retry: { attempts: 3 } });
const runner = createRunner({ hooks: logTo(console) });

const sendInvoice = flow('sendInvoice', async (order: Order, { run }) => {
  const [customer, taxRate, logo] = await Promise.all([
    run(loadCustomer, order),
    run(loadTaxRate),
    run(asResult(loadLogo), order, { timeout: 100, retry: false }), // the invoice works without it
  ]);
  const text = `${customer.name}, invoice ${order.id}, tax ${taxRate * 100}%, ${logo.ok ? 'with' : 'without'} logo`;
  await run(sendEmail, { to: customer.email, text }, { retry: false });
});

// In a worker, this is the handler of one message from the queue
await runner.run(sendInvoice, { id: 42, email: 'jane@example.com' });
```

The email is sent although one service failed and another was too slow, and the log says what happened:

<!-- docs/samples/readme/try-it.txt -->

```
ok        sendInvoice > loadCustomer (2 ms)
handled   sendInvoice > loadLogo (101 ms): took longer than 100 ms
ok        sendInvoice > loadTaxRate (128 ms)
To jane@example.com: Jane, invoice 42, tax 19%, without logo
ok        sendInvoice > sendEmail (0 ms)
ok        sendInvoice (130 ms)
```

<!-- /website -->

## The whole API

To write a flow:

| You write                        | It does                                                        | More                                           |
| -------------------------------- | -------------------------------------------------------------- | ---------------------------------------------- |
| `flow(name, fn)`                 | makes a flow from one async function                           | [Steps](docs/steps.md)                         |
| `run(step, input, options)`      | runs a step or another flow, inside a flow                     | [Steps](docs/steps.md#calling-a-step)          |
| `each(step, { concurrency })`    | makes a step that runs once for every item of an array         | [Steps](docs/steps.md#one-step-for-many-items) |
| `createFlow({ timeout, retry })` | gives you a `flow` with your own defaults for all of its steps | [Failures](docs/failures.md#set-it-once)       |

To handle what goes wrong:

| You write                           | It does                                                   | More                                           |
| ----------------------------------- | --------------------------------------------------------- | ---------------------------------------------- |
| `{ timeout: 2000 }`                 | stops waiting for a step after 2 seconds                  | [Failures](docs/failures.md#limiting-the-time) |
| `{ retry: { attempts, delay, … } }` | tries again when a step fails, and waits longer each time | [Failures](docs/failures.md#trying-again)      |
| `asResult(step)`                    | turns a failure into a value, so the flow carries on      | [Failures](docs/failures.md#carrying-on)       |
| `withUndo(step, undo)`              | undoes the step if the flow fails later                   | [Failures](docs/failures.md#undoing)           |

To run flows in an app, see what they do, and add your own parts:

| You write                                | It does                                         | More                                 |
| ---------------------------------------- | ----------------------------------------------- | ------------------------------------ |
| `createRunner({ hooks, journal })`       | runs the flows of your app, and can stop them   | [Running](docs/running.md)           |
| `hooks: logTo(console)`                  | logs a line for every step                      | [Hooks](docs/hooks.md)               |
| `openTelemetry()` from `@flow-wing/otel` | makes traces and metrics                        | [Hooks](docs/hooks.md#opentelemetry) |
| `plugins: { lock, limit, … }`            | adds options of your own to steps, experimental | [Extending](docs/extending.md)       |
| `journal: cloudflare(event, step)`       | saves each step, to carry on after a crash      | [Saving](docs/saving.md)             |

### Calling a flow

A flow is an async function, so in a test or a script you can call it without a runner. The second argument is optional, unless a step needs a context:

<!-- docs/samples/readme/run-options.ts -->

```ts
const user = await signup('jane@example.com', {
  context: { db }, // whatever your steps need, given to each of them
  signal: AbortSignal.timeout(5000), // cancels the whole flow
  hooks: logTo(console), // watches every step
});
```

`runner.run(signup, 'jane@example.com', options)` takes the same options.

If it fails, it rejects with a `FlowError`. Its `path` and message name the step, `signup > createUser: no connection`, and
`cause` is the original error.

A few things to keep in mind:

- TypeScript checks what each step gets, the context that the steps need, and the options.
- Only what you call with `run` gets the defaults, an undo and a log line. So put the work into steps.
- Pass the `signal` of a step on to `fetch` and other calls, so that they [stop too](docs/failures.md#cancelling).

## More

- [Steps](docs/steps.md), [failures](docs/failures.md), [running flows](docs/running.md), [hooks](docs/hooks.md),
  [plugins](docs/extending.md) and [carrying on after a crash](docs/saving.md)
- [Examples](examples/README.md), from a signup to a message handler that is tested against crashes and repeated messages
- [Coming from version 1 or 2](docs/migration.md)

## Development

The library is in `packages/`, and the website is in [`website/`](website/README.md), with packages of its own.

To work on flow-wing itself, [install pnpm](https://pnpm.io/installation) and run `pnpm install`. Then `pnpm test`,
`pnpm typecheck` and `pnpm lint` check the source, `pnpm test:package` checks the built package, `pnpm bench` measures what a
step costs, and `pnpm pictures` draws the pictures again.

### Releasing

All packages have the same version. Raise it in a pull request, and then run the "Publish to npm" workflow, which publishes the
version on `main`:

- The next beta: `pnpm --recursive version prerelease --preid beta --no-git-tag-version`
- Version 3: `pnpm --recursive version major --no-git-tag-version`. Also remove the remark about the beta from the install command.

npm trusts that workflow only for packages that it already has, so the first version of a package is published by hand. On an
up-to-date `main`:

```bash
npm login
pnpm install
scripts/release.sh
```

Then let npm trust the workflow, for each new package. This expires if the workflow publishes nothing within 2 days, so do it just
before the next release:

```bash
npx npm@latest trust github @flow-wing/core --file publish.yml --repo milsosa/flow-wing --allow-publish
```
