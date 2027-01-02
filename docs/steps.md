# Steps

How to put a flow together. The [first page](../README.md) shows a first one.

A flow is one async function that calls its steps with `run`. Each step can use what the ones before it returned:

<!-- docs/samples/steps/publish-photo.ts -->

```ts
const publishPhoto = flow('publishPhoto', async (photo: Photo, { run }) => {
  await run(checkSize, photo);
  const file = await run(upload, photo);
  if (photo.isPrivate) return file;

  const link = await run(createLink, file);
  await run(sendLink, { to: photo.owner, link });
  return file;
});

const file = await publishPhoto(photo);
```

Between the steps it is ordinary code, so variables, `if`, `for` and `try` work as everywhere.

![Three steps, one after the other: each one gets the answer of the one before it](pictures/one-by-one.svg)

## Calling a step

`run(step, input, options)` calls a step. The input and the options can be left out:

<!-- docs/samples/steps/run.ts -->

```ts
await run(loadRates); // needs no input
await run(loadUser, id);
await run(loadOrders, id, { timeout: 3000 }); // only this step gets 3 seconds
```

What you call with `run` gets a name in errors and logs, the options and defaults, and an undo if it has one. Code directly in the
flow, or a step that you call without `run`, gets none of that. So put the work into steps, and keep the flow for the order of
them.

The options are explained in [Failures](failures.md): [`timeout`](failures.md#limiting-the-time) and
[`retry`](failures.md#trying-again).

A step is named after its function in errors, logs and saved runs. `named` gives it a name of its own, for a function without one, or
when a minifier changes the names of your functions:

<!-- docs/samples/steps/named.ts -->

```ts
const loadUser = named('loadUser', async (id: string) => db.users.get(id));

await run(loadUser, id); // stays `loadUser` in a minified build
```

It is still a function that you can call by hand, and an undo follows its name, such as `undo loadUser`. A flow has a name already.
In a run that is [saved](saving.md), every step needs a name.

## A flow is a step too

`run` calls a flow in the same way as a function:

<!-- docs/samples/steps/flow-in-flow.ts -->

```ts
const loadAccount = flow('loadAccount', async (id: string, { run }) => ({
  user: await run(loadUser, id),
  orders: await run(loadOrders, id),
}));

const sendReport = flow('sendReport', async (id: string, { run }) => {
  const account = await run(loadAccount, id);
  await run(sendEmail, account);
});
```

An error names the whole way to the step that failed, `sendReport > loadAccount > loadOrders: no connection`.

A flow can also call itself with `run`, such as for each folder in a folder. When more than 1,000 steps are inside each other, it
fails with an error that names the flow, and undoes what it did. Without that limit, a flow that calls itself without end would fill
the memory and end the process.

## What a step gets

A step is called as `step(input, scope)`. Most steps only need the input. The scope has the rest:

| Property         | Meaning                                                                                          |
| ---------------- | ------------------------------------------------------------------------------------------------ |
| `context`        | what the caller passed as `context`, the same for all steps                                      |
| `signal`         | an `AbortSignal`, to pass on to `fetch` and other calls                                          |
| `path`           | where the step sits, such as `['sendReport', 'loadAccount', 'loadUser']`                         |
| `idempotencyKey` | a key for this call, for services that do the work [only once per key](failures.md#trying-again) |
| `run`            | only for flows: calls a step                                                                     |

The context is for what many steps share, such as a database. A step says what it needs, and so does the flow around it:

<!-- docs/samples/steps/context.ts -->

```ts
interface Services {
  db: Db;
}

const createUser = (email: string, { context }: Scope<Services>) => context.db.createUser(email);

const signup = flow('signup', async (email: string, { run }: FlowScope<Services>) => {
  const user = await run(createUser, email);
  await run(sendWelcome, user);
  return user;
});

const user = await signup('jane@example.com', { context: { db } });
```

If you forget the context, TypeScript tells you.

An ordinary step gets no `run`. If it has to call other steps, make it a flow.

## Running steps in parallel

Use `Promise.all`, as in any async function:

<!-- docs/samples/steps/at-once.ts -->

```ts
const createReport = flow('createReport', async (id: string, { run }) => {
  const [user, orders, plan] = await Promise.all([run(loadUser, id), run(loadOrders, id), run(loadPlan, id)]);
  return run(write, { user, orders, plan });
});
```

![Three steps start at once, and the next step waits for the slowest](pictures/at-once.svg)

If one of them fails and ends the flow, the others are cancelled. To carry on without it, see
[Failures](failures.md#carrying-on).

A flow doesn't leave steps behind. If it ends while one is still running, such as the slower one in a `Promise.race`, that step is
cancelled and undone.

## One step for many items

`each` makes a step that runs once for every item of an array. It gives the outputs in the same order, and can limit how many
run at once:

<!-- docs/samples/steps/each.ts -->

```ts
const photos = await run(each(resize, { concurrency: 2 }), files); // two at a time. Without it, all at once
```

![Five photos, two at a time](pictures/each.svg)

It takes a `timeout` and `retry` too, and they count for each item: `each(resize, { concurrency: 2, timeout: 5000 })`. Options on
`run` count for the whole list.

## Choosing a step

`if` and `switch` are enough for most flows. For many cases,
[ts-pattern](https://github.com/gvergnaud/ts-pattern) fits well, which you install separately:

<!-- docs/samples/steps/choose.ts -->

```ts
import { match, P } from 'ts-pattern';

const pay = flow('pay', (payment: Payment, { run }) =>
  match(payment)
    .with({ type: 'card' }, (card) => run(chargeCard, card))
    .with({ type: 'transfer', amount: P.number.gt(1000) }, (transfer) => run(review, transfer))
    .with({ type: 'transfer' }, (transfer) => run(debit, transfer))
    .with({ type: 'voucher' }, ({ code }) => `used ${code}`)
    .exhaustive(),
);
```

A payment type that you forgot is a type error. Failures can be matched too:

<!-- docs/samples/steps/match-failure.ts -->

```ts
const checkout = flow('checkout', async (payment: Payment, { run }) =>
  match(await run(asResult(pay), payment))
    .with({ ok: true }, ({ value }) => value)
    .with({ error: { cause: P.instanceOf(CardDeclined) } }, () => 'try another card')
    .with({ ok: false }, ({ error }) => {
      throw error;
    })
    .exhaustive(),
);
```

[examples/checkout.ts](../examples/checkout.ts) puts all of this together:

![The checkout example: check the stock and calculate the total in parallel, branch on the payment, and turn every failure into an answer for the customer](pictures/checkout.svg)
