# From plain code to a flow

How to turn a function that you already have into a flow. Each step is a small change, and you can stop after any of them and have
working code.

## 1. Pick one function

Take one that calls several services, such as this one. It places an order:

<!-- docs/samples/from-plain-code/1-plain.ts -->

```ts
async function placeOrder(order: Order) {
  const total = priceOf(order.items);
  await threeTimes(() => reserveStock(order.id, order.items));
  await chargeCard({ orderId: order.id, total });
  await shipParcel(order);
  return total;
}
```

`threeTimes` is a helper of this shop. If shipping fails, the customer has paid and the stock stays reserved.

## 2. Make it a flow

Wrap the function in `flow`, and give it a name:

<!-- docs/samples/from-plain-code/2-flow.ts -->

```ts
const placeOrder = flow('placeOrder', async (order: Order) => {
  const total = priceOf(order.items);
  await threeTimes(() => reserveStock(order.id, order.items));
  await chargeCard({ orderId: order.id, total });
  await shipParcel(order);
  return total;
});
```

It is still an async function, so `await placeOrder(order)` stays the same and gives the same result. Two things can touch its callers:

- **Errors.** A flow rejects with a `FlowError`, and the original error is its `cause`. So a caller that checks for an error of yours
  has to look at `error.cause`. Search for all callers, because your tests may not cover each one.
- **Several arguments.** A flow takes one input. Put them into an object: `placeOrder({ order, coupon })`.

## 3. Call the services with `run`

`run(step, input)` calls a function as a step, so that it has a name in errors and logs. Calculations stay ordinary code:

<!-- docs/samples/from-plain-code/3-run.ts -->

```ts
const reserveItems = ({ id, items }: Order) => reserveStock(id, items); // two arguments become one

const placeOrder = flow('placeOrder', async (order: Order, { run }) => {
  const total = priceOf(order.items);
  await threeTimes(() => run(reserveItems, order));
  await run(chargeCard, { orderId: order.id, total });
  await run(shipParcel, order);
  return total;
});
```

The services are called as before, in the same order, so your tests should still pass. Look out for these:

- **A step takes one input too.** Write a small function around a service with several arguments, as above, or around a method of an
  object: `(id) => db.users.get(id)`.
- **The second argument of a step is its [scope](steps.md#what-a-step-gets).** So a function with an optional second argument also needs
  a small function around it.
- **Await every step.** When a flow ends, steps that are still running are cancelled.

## 4. Set time limits and retries once

`createFlow` sets them for every step. Move what your own helpers do into [`retry`](failures.md#trying-again), and delete them in the same
change, or the tries multiply:

<!-- docs/samples/from-plain-code/4-defaults.ts -->

```ts
const flow = createFlow({ timeout: 2000, retry: { attempts: 3 } }); // for every step

const placeOrder = flow('placeOrder', async (order: Order, { run }) => {
  const total = priceOf(order.items);
  await run(reserveItems, order);
  await run(chargeCard, { orderId: order.id, total }, { retry: false }); // never charge twice
  await run(shipParcel, order);
  return total;
});
```

> [!IMPORTANT]
> Turn retries off for a step that isn't safe to repeat.

Two settings are easy to get wrong when you move a helper:

- **`delay`** is only the first wait. It doubles after each try, and a part of it is random. If your helper always waits
  equally long, add `backoff: 'constant'`.
- **`shouldRetry`** gets the `FlowError`, so check `error.cause`. A check of `error` itself compiles, but never finds your own errors, and
  they are tried again.

If the service of such a step takes an [idempotency key](failures.md#trying-again), send that, and you can leave them on.

A step can have a time limit of its own: `run(chargeCard, payment, { timeout: 5000, retry: false })`.

A service can still finish its work after the time limit, such as a charge that came through late. That is what the next step is for.

## 5. Say how to undo a step

Only where something would be left behind. If shipping fails now, the card is refunded and the stock is released:

<!-- docs/samples/from-plain-code/5-undo.ts -->

```ts
const reserveItems = ({ items }: Order, { idempotencyKey }: Scope) => reserveStock(idempotencyKey, items);
const releaseItems = (_: Order, { stepIdempotencyKey }: UndoScope) => releaseStock(stepIdempotencyKey);
const payOrder = (payment: Payment, { idempotencyKey }: Scope) => chargeCard({ ...payment, id: idempotencyKey });
const refundOrder = (_: Payment, { stepIdempotencyKey }: UndoScope) => refundCard(stepIdempotencyKey);

const reserve = withUndo(reserveItems, releaseItems);
const pay = withUndo(payOrder, refundOrder);

const placeOrder = flow('placeOrder', async (order: Order, { run }) => {
  const total = priceOf(order.items);
  await run(reserve, order);
  await run(pay, { orderId: order.id, total }, { retry: false });
  await run(shipParcel, order);
  return total;
});
```

> [!IMPORTANT]
> An undo must not touch what an earlier call did.

If the same order comes in twice and the second call fails, a refund by the order's id would give back the first payment. So each step
sends its `idempotencyKey` as the id, and its undo gets the same one as
[`stepIdempotencyKey`](failures.md#telling-a-service-what-to-undo). It is new for each call, unless you start the flow with an `id` of
your own. The flow itself stays as it was.

If a service makes its own ids, undo by the one that the step returned: `(input, { output }) => …`. An undo also runs for the step that
failed. Then `output` is `undefined`, and there may be nothing to undo, so that has to be safe too. [Undoing](failures.md#undoing) has
the details. An undo that you wrote by hand, such as in a `catch`, goes away here.

- **In your tests,** a list of all calls gets one more: the undo of the step that failed.
- **Retries** of an undo are the ones from `createFlow`. The `retry: false` of its step doesn't count for it.

## 6. Pass `signal` on

A time limit or a cancelled flow can't stop a service by force. It tells the step with `signal`, so give that to `fetch`, or to
whatever calls the service:

<!-- docs/samples/from-plain-code/6-signal.ts -->

```ts
const reserveItems = ({ id, items }: Order, { signal }: Scope) => reserveStock(id, items, signal);

await placeOrder(order, { signal: request.signal }); // stops when the customer leaves
```

## 7. Start it with a runner

The runner logs each step. Its `shutdown()` stops the open runs, so [call that when your app stops](running.md#stopping-the-app):

<!-- docs/samples/from-plain-code/7-runner.ts -->

```ts
const runner = createRunner({ hooks: logTo(console) }); // one for the whole app

await runner.run(placeOrder, order, { signal: request.signal });
```

## With a coding assistant

Give it this page and the function. Some answers it can't find in the code, so decide them yourself: how long is too long, which
steps are safe to repeat, how to undo the others, and whether the same input can come in twice.
