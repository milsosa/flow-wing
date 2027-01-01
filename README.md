# Flow-wing [![Build Status](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml/badge.svg)](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml)

> Composable async flows for TypeScript. Retry, time out, cancel and trace any step. No dependencies.

Most of what an application does is a flow: load this, check that, save it, tell someone. We write it as if everything works.
But real services are slow, fail, or stop halfway, so sooner or later a flow needs retries, time limits, a way to cancel, and
logs. They often come late and one at a time, until the few lines that matter are hidden among the code that protects them.

JavaScript gives us good building blocks for this, such as `async`/`await` and `AbortSignal`. flow-wing is a small layer on top of
them. The happy path stays the code you read, and what protects it has a fixed place beside it:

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

A **step** is any function, such as `loadCustomer`. A **flow** is an async function that calls its steps with `run`, and it can be
a step of another flow. Everything else in it is ordinary code.

What stays with you are the decisions that only you can make, such as how long is too long, and whether a step is safe to repeat.

Other libraries can retry, time out and cancel too. [Where it fits](#where-it-fits) says why to choose this one, and when to choose
another.

## Try it

```bash
npm install flow-wing
```

Save this as `invoice.ts`, and run it with `node invoice.ts`:

<!-- docs/samples/readme/try-it.ts -->

```ts
import { setTimeout as sleep } from 'node:timers/promises';
import { asResult, createFlow, createRunner, logTo, type Scope } from 'flow-wing';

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

## Where it fits

Use it **inside one process**, where one piece of work makes several calls that can fail or hang: a web request that asks a few
services, a background job, a script, or the handler of one message from a queue.

It makes that work reliable, but it doesn't replace the architecture between your services. Calling a few of them from one flow is
fine. If they should keep working while another one is down, or if several react to the same event, let them talk through events or
a queue. A flow then fits inside each handler.

Something else is a better fit when:

- **Two or three simple steps are enough.** Use plain `await`.
- **All the writes go to one database.** Use a transaction.

If the work has to survive a crash, or waits for days, run the flow on a platform that saves its steps, such as Cloudflare Workflows
or DBOS. The flow stays the same: see [Carrying on after a crash](docs/saving.md).

### Compared to other libraries

These libraries solve many of the same problems, and some of them do more. They differ most in how you write a flow:

| Library                                              | What it does                                                                                                                                                         | Choose it when                                                                                      |
| ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- |
| [awaitly](https://github.com/jagreehal/awaitly)      | Async functions made of steps, with retries, time limits and undo. Runs can carry on after a crash, wait for a person, or stream.                                    | You want every possible error of a flow in its types, and a result object instead of thrown errors. |
| [kompensa](https://github.com/sirelves/kompensa)     | Retries, time limits, undo, parallel steps and cancelling. Has idempotency keys, locks across servers, and runs that carry on after a crash, with Postgres or Redis. | You want all of that ready to use, and like a flow as a chain of named steps.                       |
| [Effect](https://effect.website)                     | A whole ecosystem: typed errors, retries, concurrency, cancelling, resources and streams, and also HTTP APIs, SQL and durable workflows.                             | You want one foundation for the whole application.                                                  |
| [cockatiel](https://github.com/connor4312/cockatiel) | Retries, circuit breakers, time limits, fallbacks, and a limit for calls at the same time. They combine into one policy.                                             | You want to protect single calls. It works inside a step of a flow too.                             |

Choose flow-wing when you want to keep plain async functions and thrown errors:

- **Your code stays as it is.** Steps are the functions you already have, and errors are thrown and caught as usual.
- **Protection is set once.** A step that differs says so where it is called.
- **You can start with one flow.** There are no dependencies to add, and the rest of the application doesn't change.
- **The same flow runs in more than one place:** in plain Node.js, in a test, or on a platform that saves its steps.

## A real use

A web shop holds a flight and a hotel while the customer waits. A slow airline must not keep them waiting, and nothing may
stay held if the hotel is full or the customer closes the page:

<!-- docs/samples/readme/hold-trip.ts -->

```ts
import { asResult, each, flow, withUndo } from 'flow-wing';

const findFlight = flow('findFlight', async (city: string, { run }) => {
  const airlines = await run(listAirlines, city);
  const answers = await run(each(asResult(askAirline), { timeout: 200 }), airlines); // too slow? leave it out
  return pickCheapest(answers);
});

const holdOffer = withUndo(hold, release);

const holdTrip = flow('holdTrip', async (city: string, { run }) => {
  const [flight, hotel] = await Promise.all([
    run(findFlight, city),
    run(askHotels, city, { timeout: 200, retry: { attempts: 2 } }),
  ]);
  await run(each(holdOffer), [flight, hotel]); // one can't be held? release the other
  return [flight, hotel];
});

const offers = await holdTrip('Lisbon', { signal }); // aborted when the customer leaves
```

`hold`, `release` and the others are plain functions that call a service. This is what the flow does when the hotel is full,
with each line of code above the calls it makes:

![The flight and the hotel are searched at once. Then both are held, the hotel turns out to be full, and the flight is released](docs/pictures/hold-trip.svg)

Run it with a real web server: [examples/hold-trip.ts](examples/hold-trip.ts).

## Everything there is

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

| You write                               | It does                                         | More                                       |
| --------------------------------------- | ----------------------------------------------- | ------------------------------------------ |
| `createRunner({ hooks, journal })`      | runs the flows of your app, and can stop them   | [Running](docs/running.md)                 |
| `hooks: logTo(console)`                 | logs a line for every step                      | [Watching](docs/watching.md)               |
| `openTelemetry()` from `flow-wing/otel` | makes traces and metrics                        | [Watching](docs/watching.md#opentelemetry) |
| `plugins: { lock, limit, … }`           | adds options of your own to steps, experimental | [Extending](docs/extending.md)             |
| `journal: cloudflare(step)`             | saves each step, to carry on after a crash      | [Saving](docs/saving.md)                   |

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

## Good to know

- Steps are plain functions, so they work without flow-wing, and you can test them without it.
- TypeScript checks what each step gets, the context that the steps need, and the options.
- Only what you call with `run` gets the defaults, an undo and a log line. So put the work into steps.
- Pass the `signal` of a step on to `fetch` and other calls, so that they [stop too](docs/failures.md#cancelling).

It needs Node 22.12 or later, and works in the browser too. To run a `.ts` file without a build step, as above, you need Node 22.18.

## More

- [Steps](docs/steps.md), [failures](docs/failures.md), [watching a run](docs/watching.md),
  [plugins](docs/extending.md) and [carrying on after a crash](docs/saving.md)
- [Examples](examples/README.md), from a signup to a message handler that is tested against crashes and repeated messages
- [Coming from version 1](docs/migration.md)

To work on flow-wing itself, [install pnpm](https://pnpm.io/installation) and run `pnpm install`. Then `pnpm test`,
`pnpm typecheck` and `pnpm lint` check the source, `pnpm test:package` checks the built package, `pnpm bench` measures what a
step costs, and `pnpm pictures` draws the pictures again.
