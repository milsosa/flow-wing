# Flow-wing [![Build Status](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml/badge.svg)](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml)

> Composable async flows that are resilient, undoable, cancellable and traceable

**Version 3 is being built.** The [plan](https://github.com/milsosa/flow-wing/issues/25) says what it will do. It is a
rewrite, and shares no API with version 2.

## Flows

A **step** is any function. A **flow** is an async function made of steps, so a flow can be a step of another flow.

`flow<Input, Context>(name)` starts an empty flow, and `.pipe(step)` adds a step that gets the previous output. It returns a
new flow and leaves the old one alone, so you can branch from a common start.

```ts
const signup = flow<string, { db: Db }>('signup')
  .pipe(parseEmail)
  .pipe('create user', (email, { context }) => context.db.createUser(email));

const user = await signup('jane@example.com', { context: { db } });
```

A step is called as `step(input, scope)`. `scope` has:

|                    |                                                          |
| ------------------ | -------------------------------------------------------- |
| `context`          | the value the caller passed as `context`                 |
| `path`             | where the step sits, such as `['signup', 'create user']` |
| `signal`           | an `AbortSignal`, to pass on to `fetch` and friends      |
| `run(step, input)` | calls another step from inside this one                  |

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

Everything else is the same. The flow waits for the step, and if it fails, the flow fails. It takes a name and an
`undo` too.

It passes on the same object, not a copy, so a step that changes its input changes it for the next steps too.

## Running steps together

```ts
all({ user: loadUser, posts: loadPosts }); // same input to each, gives { user, posts }
each(loadUser, { concurrency: 5 }); // one call per item of an array, keeps the order
```

The first failure rejects the flow straight away and aborts the others.

## Failures

A flow rejects with a `FlowError`. Its `path` names the step that failed, and `cause` is the original error. `undoErrors` lists the
[undos](#rolling-back) that failed too.

## Cancelling

```ts
await signup(email, { context, signal: AbortSignal.timeout(5000) });
```

The flow rejects at once, or as soon as it has [rolled back](#rolling-back), and the error names the step that was running. JavaScript can't stop a function from outside, so
that step carries on in the background unless it uses `signal`. Pass it on wherever you can, as in `fetch(url, { signal })`.

Steps that were started with `run` never outlive the step that started them. When it ends or fails, those that are still
running are cancelled.

## Rolling back

```ts
const placeOrder = flow<Order>('placeOrder')
  .pipe('reserve', reserveStock, { undo: releaseStock })
  .pipe('charge', chargeCard, { undo: refundCard })
  .pipe('ship', ship);
```

If shipping fails, or the run is cancelled, the flow refunds the card, releases the stock, and only then rejects. This is
known as a saga.

- An undo gets the step's input, and `scope` with the step's `output`.
- **It also runs for the step that failed**, because a charge that timed out may still have gone through. So it must be
  safe to run when there is nothing to undo. To stop a late charge, cancel it by an id of your own, such as the order's.
- The flow waits for its undos, even when it's cancelled. One that never answers holds it forever.
- An undo that fails doesn't stop the others. The error lists it in `undoErrors`: that work is still there, so tell someone.
- A flow inside another one is undone too if the outer one fails later, unless you give it an `undo` of its own.
- If a step fails and you catch that, so the flow carries on, what had finished inside the step is still undone.
- The list of undos is in memory. It doesn't survive a crash of the process.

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
old one finished.

## Development

It needs Node 22.12 or later. `npm test`, `npm run typecheck` and `npm run lint` check the source. `npm run test:package`
builds the package, installs it into an empty project and uses it from there.
