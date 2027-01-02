# Failures

What to do when a step fails, takes too long, or isn't needed any more.

A flow rejects with a `FlowError`:

- `path` names the step that failed, such as `['reserveTrip', 'findFlight', 'listAirlines']`. The message has it too, so you still
  see it where a stack trace gets cut off.
- `cause` is the original error, with its stack.
- `undoErrors` lists the [undos](#undoing) that failed too.

## Carrying on

In a flow, `try` and `catch` work as in any function. This one asks a second service when the first has given up:

<!-- docs/samples/failures/other-service.ts -->

```ts
const findRate = flow('findRate', async (currency: string, { run }) => {
  try {
    return await run(loadRate, currency);
  } catch {
    return run(loadRateElsewhere, currency);
  }
});
```

For steps that run at once, use `asResult`. It turns a failure into a value, as `Promise.allSettled` does, so that one failure
doesn't end the others:

<!-- docs/samples/failures/as-result.ts -->

```ts
const results = await run(each(asResult(sendInvite)), guests);
const invited = results.filter(({ ok }) => ok); // each one is { ok: true, value } or { ok: false, error }
```

The options that you give to `run` reach the step inside: `run(asResult(loadTips), id, { timeout: 100 })`. Cancelling the flow still
stops it.

## Limiting the time

<!-- docs/samples/failures/time-limit.ts -->

```ts
await run(callPaymentService, payment, { timeout: 2000 }); // milliseconds
```

After that the step fails, and its `signal` tells it to stop. An answer that comes later is ignored.

## Trying again

<!-- docs/samples/failures/try-again.ts -->

```ts
await run(callPaymentService, payment, { timeout: 2000, retry: { attempts: 3 } }); // 3 tries, of 2 seconds each
```

![One try takes too long, one fails, and the third works](pictures/retry.svg)

| Option        | It says                                                                                                    |
| ------------- | ---------------------------------------------------------------------------------------------------------- |
| `attempts`    | how many tries, counting the first                                                                         |
| `delay`       | milliseconds before the second try, 200 by default                                                         |
| `backoff`     | `'exponential'`, the default, doubles the wait each time, up to 30 seconds. `'constant'` keeps it the same |
| `shouldRetry` | whether a failure is worth another try. It gets the `FlowError`. Without it, every failure is              |

`delay` can also be a function of how many tries have failed. Half of an exponential wait is random, so that many clients don't all
come back at the same moment.

A declined card stays declined, so it can fail at once, while a timeout gets three tries:

<!-- docs/samples/failures/which-errors.ts -->

```ts
await run(callPaymentService, payment, {
  retry: { attempts: 3, shouldRetry: ({ cause }) => !(cause instanceof CardDeclined) }, // an error of your own
});
```

For rules of your own, `retry` can be a function. It gets the error and how many tries have failed, and returns the milliseconds to
wait, or `false` to give up:

<!-- docs/samples/failures/when-server-says.ts -->

```ts
// Your own error, thrown by loadCustomer when the server answers "too many requests" and how long to wait
class RateLimited extends Error {
  retryAfterMs = 1000;
}

const whenServerSays = (error: FlowError, failures: number) =>
  error.cause instanceof RateLimited && failures < 10 && error.cause.retryAfterMs;

await run(loadCustomer, id, { retry: whenServerSays });
```

> [!IMPORTANT]
> A step that is tried again must be safe to repeat.

Many services take an idempotency key for this, and do the work only once for
each key. Every call of a step has one, which stays the same when that call is tried again:

<!-- docs/samples/failures/idempotency-key.ts -->

```ts
const chargeCard = (order: Order, { signal, idempotencyKey }: Scope) =>
  fetch('https://payments.example/charges', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify(order),
    signal,
  });
```

It is made of the id of the run and the names of the steps, such as `order-42 > placeOrder > chargeCard`. A run with a
[journal](saving.md) gets its id from there; otherwise give it an `id` that you know, so the key stays the same when the run
starts again after a crash. Keep the names to plain ASCII, because a header can't hold other characters.

## Set it once

`createFlow` gives you a `flow` with defaults for all of its steps. An app can have several, such as one for web requests with short
times and one for nightly jobs with more tries:

<!-- docs/samples/failures/defaults.ts -->

```ts
export const flow = createFlow({ timeout: 1000, retry: { attempts: 3 } });

const placeOrder = flow('placeOrder', async (order: Order, { run }) => {
  await run(chargeCard, order, { timeout: 5000 }); // 3 tries, of 5 seconds each
  return run(shipParcel, order, { retry: false }); // one try, of 1 second
});
```

- An option on a step **replaces** the default as a whole. `retry: { attempts: 5 }` doesn't keep the default `delay`.
- `false` turns a default off.
- Defaults count for every function that you call with `run`, for each item of `each`, and for undos. They don't count for a flow as
  a whole, so tries don't multiply, and a long flow isn't cut off.
- A flow inside another one keeps the defaults of its own `createFlow`. One made with plain `flow` uses those of the flow around it.

Options that you give to a flow count for all of it. This gives each try 1 second, and all of them together 5:

<!-- docs/samples/failures/limit-for-all-tries.ts -->

```ts
const charge = flow('charge', (order: Order, { run }) =>
  run(chargeCard, order, { timeout: 1000, retry: { attempts: 5 } }),
);

await run(charge, order, { timeout: 5000 });
```

## Cancelling

<!-- docs/samples/failures/cancel.ts -->

```ts
await signup(email, { signal: AbortSignal.timeout(5000) });
```

The flow rejects at once, or as soon as it has [undone](#undoing) its steps, and the error names the step that was running.
JavaScript can't stop a function from outside, so that step carries on in the background unless it uses `signal`. Pass it on
wherever you can:

<!-- docs/samples/failures/pass-signal.ts -->

```ts
const loadUser = async (id: string, { signal }: Scope) => {
  const answer = await fetch(`https://users.example.com/${id}`, { signal });
  return answer.text();
};
```

## Undoing

Most flows don't need this. If a step only reads, there is nothing to undo, and if all the writes go to one database, a
transaction is safer. If the steps belong to different services, each of them should undo its own work when it hears that
something failed, which is a saga over your event bus.

`withUndo` is for what is left: one process that changes things in several places, and would leave a mess behind if it stopped
halfway. Here, files without a record:

<!-- docs/samples/failures/undo.ts -->

```ts
const savePhoto = withUndo(uploadPhoto, deletePhoto);
const savePreview = withUndo(uploadPreview, deletePreview, { timeout: 5000, retry: { attempts: 10 } });

const publishPhoto = flow('publishPhoto', async (photo: Photo, scope) => {
  const { run, idempotencyKey: id } = scope; // `id` is new for each call
  await run(savePhoto, { ...photo, id });
  await run(savePreview, { ...photo, id });
  return run(saveRecord, { ...photo, id });
});
```

![Saving the record fails, so the preview is deleted, and then the photo](pictures/undo.svg)

If saving fails, or the run is cancelled, the flow deletes the preview, then the photo, and only then rejects.

What to know when you write an undo:

- **It is a best effort.** The undos are kept in memory, so if the process dies, nothing is undone, unless the run
  [saves its steps](saving.md). Clean up leftovers with a regular job if they matter.
- **It also runs for the step that failed**, because an upload that timed out may still have arrived. So it must be safe to run
  when there is nothing to undo.
- **It must not touch what an earlier call did.** If the same photo is published twice and the second time fails, deleting it by its
  name would delete the first one. So the photo gets an `id` that is new for each call: the `idempotencyKey` of the flow, or an id
  that a service made. Runs that you start with the same `id` share their keys.
- **It waits until the step has really ended.** JavaScript can't stop a function, so an upload that was cut short may still finish,
  and deleting it before that would leave it there. A step that passes `signal` on ends at once. Otherwise it gets the closest
  `timeout` around the step once more (including one on an outer flow), or 5 seconds if none is set, counted from when the flow
  gave up on it. To change that, set a `timeout` for the step, or [once](#set-it-once) for all of them.
- **After that it runs anyway**, and the step may still finish later. If a step can take longer, give it a longer `timeout`, or let
  the service refuse work that was already undone.
- It gets the step's input, and a scope with the step's `output`, which is `undefined` if the step failed, and the
  `stepIdempotencyKey`, which is [always there](#telling-a-service-what-to-undo).
- Its options are the third argument of `withUndo`. An undo often deserves more tries than its step. Without options it gets the
  defaults, but not the `timeout` and `retry` of its step.
- The flow waits for it, even when it's cancelled. Give it a `timeout`, or one that never answers holds the flow forever.
- If it fails, the others still run. The error lists it in `undoErrors`: that work is still there, so tell someone.

What is undone when:

- A flow inside another one is undone too if the outer one fails later. If you give that flow an undo with `withUndo`, only this one
  runs.
- If a flow inside fails and you catch that, what had finished in it is undone before you carry on. The same goes for a failure that
  `asResult` turned into a value.
- No new try starts after an undo has failed, because it could do the same work twice.

### Telling a service what to undo

A charge that timed out may still have arrived, but it returned no id to refund. So an undo also gets the
[idempotency key](#trying-again) that its step sent, as `stepIdempotencyKey`. It names that one call, and not another charge for
the same order:

<!-- docs/samples/failures/undo-by-key.ts -->

```ts
const refundCard = (order: Order, { signal, idempotencyKey, stepIdempotencyKey }: UndoScope) =>
  fetch('https://payments.example/refunds', {
    method: 'POST',
    headers: { 'Idempotency-Key': idempotencyKey },
    body: JSON.stringify({ orderId: order.id, chargeKey: stepIdempotencyKey }),
    signal,
  });

const charge = withUndo(chargeCard, refundCard);
```

There are two keys because a refund is a request of its own: `idempotencyKey` makes sure that it happens only once, and
`stepIdempotencyKey` says which charge it is for. The service has to be able to find the charge by its key.

Runs that you start with the same `id` have the same keys, so they count as one run that starts again. If one of them fails, it
undoes what an earlier one did. Give separate requests separate ids.

### Cleaning up in any case

An undo is for failures. To clean up in any case, such as closing a file, use JavaScript's own `await using` in the flow:

<!-- docs/samples/failures/close-file.ts -->

```ts
const importFile = flow('importFile', async (path: string, { run }) => {
  await using file = await run(openFile, path); // closed when the flow ends, whether it worked or not
  return await run(importRows, file); // without `await`, the file closes before its rows are imported
});
```

TypeScript compiles this for older versions of Node. Without TypeScript, it needs Node 24.

If the run has a [journal](saving.md), let one step open the file, import the rows and close it. A journal saves the output of each
step as plain data, and an open file can't be saved.

### If the process can crash

If your process can crash and start again, use one undo for the whole flow, because a new run doesn't know which steps the
old one finished. [The order example](../examples/orders/README.md) shows how, and is tested against thousands of
combinations of failures. Or run the flow on a platform that [saves its steps](saving.md).
