# Flow-wing [![Build Status](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml/badge.svg)](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml)

> Small, typed, pipeable flows on top of async/await

A **step** is any function. A **flow** is an async function made of steps, so a flow can be a step of another flow.
That is the whole model. There are no dependencies.

```ts
import { all, flow } from 'flow-wing';

const signup = flow<string, { db: Db }>('signup')
  .pipe(parseEmail)
  .pipe('create user', (email, { context }) => context.db.createUser(email))
  .pipe(all({ user: (user) => user, plan: loadPlan, friends: loadFriends }));

const { user, plan, friends } = await signup('milton@example.com', { context: { db } });
```

What you get over plain `await`:

- **Errors that say where.** `signup > all > plan: connection refused`, with the original error as `cause`.
- **Cancelling that reaches everything.** One `AbortSignal` goes to every step, and a failure in `all` or `each`
  aborts the siblings.
- **A shared context** without threading it through every call.
- **Types that follow the data** from step to step, including through `all` and pattern matching.

If you don't need those, `await` is simpler.

![Six ways to use flow-wing: compose, do different things at once, do one thing to every item, branch, retry, and handle errors](docs/patterns.svg)

## Install

```bash
npm install flow-wing
```

It needs Node 22.12 or later.

## Flows

`flow<Input, Context>(name)` starts an empty flow, and `.pipe(step)` adds a step. Each step receives the previous output.
`.pipe()` returns a new flow and leaves the old one alone, so you can branch from a common start.

A step is called as `step(input, run)`. `run` has:

| | |
| --- | --- |
| `context` | the value the caller passed as `context` |
| `signal` | an `AbortSignal`, to pass on to `fetch` and friends |
| `path` | where the step sits, such as `['signup', 'create user']` |
| `to(step)` | calls another step from inside this one, see [Choosing a branch](#choosing-a-branch) |

Steps are labelled by function name. Minifiers change those, so pass a name, `.pipe('create user', fn)`,
when the label matters.

## Running steps together

```ts
all({ user: loadUser, posts: loadPosts }) // same input to each, gives { user, posts }
each(loadUser, { concurrency: 5 }) // one call per item of an array, keeps the order
```

The first failure rejects the flow straight away and aborts the others. JavaScript can't stop a function from outside,
so a step only stops early if it uses `signal`.

## Failures

A flow rejects with a `FlowError`, which has `path` and `cause`. To carry on instead, wrap a step in `attempt`:

```ts
each(attempt(sendInvite)) // gives { ok: true, value } or { ok: false, error } for each item
```

## Retrying

```ts
import { isMatching, P } from 'ts-pattern';

retry(callBank, {
  attempts: 3, // counting the first
  delay: (failures) => failures * 200, // or a number, in milliseconds
  when: isMatching({ cause: P.instanceOf(BankTimeout) }), // or any function of the FlowError
});
```

`when` decides whether a failure is worth another try, so a declined card can fail at once while a timeout gets three
chances. Without it, every failure is retried. `retry` takes a whole flow too, and then runs it from its start.

## Cancelling

```ts
await signup(email, { context, signal: AbortSignal.timeout(5000) });
```

## Choosing a branch

Inside a step, `to(step)` runs another step or flow with the same context, signal and path. It fits
[ts-pattern](https://github.com/gvergnaud/ts-pattern), which you install separately:

```ts
import { match, P } from 'ts-pattern';

const pay = flow<Payment>('pay').pipe('route', (payment, { to }) =>
  match(payment)
    .with({ type: 'card' }, to(chargeCard))
    .with({ type: 'transfer', amount: P.number.gt(1000) }, to(review))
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
  .pipe(attempt(pay))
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

`to` knows nothing about ts-pattern, so `if`, `switch` and other matchers work as well.

In a `match`, give `to` a function whose parameter has a type, or a flow. TypeScript can't infer the parameter of
`to((x) => ...)` there. Write short branches as plain functions, as in the last two above.

## All of it together

Every piece takes a step and gives back a step, so they combine freely: `each(attempt(retry(loadUser, { attempts: 3 })))`
loads many users, tries each up to three times, and reports the ones that still fail.

This is [examples/checkout.ts](examples/checkout.ts), which uses every piece:

![The checkout example: prepare the order, branch on the payment, retry bank timeouts, and turn every outcome into an answer](docs/checkout.svg)

## Coming from v2

Version 3 is a rewrite and shares no API with v2.

| v2 | v3 |
| --- | --- |
| `flow.waterfall([a, b])` | `flow().pipe(a).pipe(b)` |
| `flow.parallel({ a, b }, { concurrency })` | `all({ a, b }, { concurrency })` |
| `flow.series([a, b])` | `all({ a, b }, { concurrency: 1 })` |
| `(ctx, input) => ...` | `(input, { context }) => ...` |
| `.run(ctx)` giving `{ results, errors, context }` | `f(input, { context })` giving the result |
| `abortOnError: false` | `attempt(step)` |
| `.asTask()`, `Task.create()` | not needed, flows and functions are steps |
| callback tasks | `util.promisify` |
| `TaskError` (VError) | `FlowError`, with `path` and `cause` |

## Development

`npm test`, `npm run typecheck` and `npm run lint` check the source. `npm run test:package` builds the package, installs it
into an empty project and uses it from there.
