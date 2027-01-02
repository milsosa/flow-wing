# Carrying on after a crash

A flow lives in memory, so it is gone when its process dies. That is fine for work that takes a second and can start again. For work
that must finish, or that waits for days, run the flow on a platform that saves the output of each step. After a crash, the platform
starts the run again, and the steps that were done give back their saved output.

This makes one flow in one service reliable. Between services that should work without each other, it doesn't replace events or a
queue: see [Where it fits](../README.md#where-it-fits).

<!-- website: crash.md --><!-- /website -->

## Giving a run a journal

The flow stays the same. The run, or the [runner](running.md) of your app, gets a `journal`, which remembers what each step did.
For Cloudflare Workflows, install `@flow-wing/cloudflare`:

```bash
npm install @flow-wing/cloudflare
```

<!-- docs/samples/saving/cloudflare.ts -->

```ts
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { cloudflare } from '@flow-wing/cloudflare';

// Cloudflare Workflows
export class OrderWorkflow extends WorkflowEntrypoint<Env, Order> {
  async run(event: WorkflowEvent<Order>, step: WorkflowStep) {
    const context = { db: this.env.DB }; // whatever your steps need
    return placeOrder(event.payload, { context, journal: cloudflare(event, step) });
  }
}
```

For any other platform, a journal is an object with the `id` of the run and one method. `id` is the id that the platform gives
the run, which has to stay the same after a crash so that [idempotency keys](failures.md#trying-again) stay the same too.
`record` does the work and saves what that returns, or returns what it saved for this step before:

<!-- docs/samples/saving/dbos.ts -->

```ts
// DBOS, which saves to your Postgres database. Inside your workflow:
const id = DBOS.workflowID;
if (!id) throw new Error('expected a DBOS workflow');
const journal: Journal = { id, record: ({ name }, work) => DBOS.runStep(work, { name }) };
await placeOrder(order, { context, journal });
```

`work` returns normally when a step failed too, with the failure as plain data. So a step that failed stays failed after a crash,
and the platform doesn't try it again on top of your own `retry`.

> [!NOTE]
> DBOS and AWS durable functions only carry on a run whose steps end in the same order as before. So on these two, call steps one after
> another, and use `each` with `concurrency: 1`.

If `record` fails, the step fails, and the run undoes what it did, because some platforms use this to signal that a run is over. So a journal
of your own should retry on its own when its database is briefly unreachable.

Besides its `name`, a step has a `kind`, which is `step` or `undo`, and a `position`, such as `1.2`.

## Changing a flow

A run that carries on gets the code that is there now. If a step that it has done has another name or place in that code, the step can
run again, and charge a card twice. Some platforms notice such a change and stop the run, but not all of them.

> [!WARNING]
> Leave a flow as it is while runs of it are open.

Add the changed flow next to it, as a workflow of its own on your platform, and
start new runs with that one. Remove the old flow when its last run has ended.

## Cancelling

Cancel a run with its `signal`, and it undoes what it did. That also works after a crash: the run first gets back what it did before,
and does nothing new.

## What is saved

- **Every function that you call with `run`**, with all its tries, and every undo. A flow itself is not saved, only the steps in it.
  So work that should survive a crash goes into a step.
- **Under a name of its own**, even in a loop: `pay > charge`, then `pay > charge #2`. So with a journal, a step without a name fails.
  Use a function that has one, or [`named`](steps.md).
- **As no longer needed**, when the flow around it ended first. So the slower step in a `Promise.race` can't win after a crash.
  One exception: a step that was being saved just as it lost can still win then.
- **As plain data.** An output has to be the same when it comes back, so a `Date` or a class usually doesn't work. An error keeps its
  name and message, but not its class, so check for `error.cause.name`, or inside the step.

A saved step doesn't run again, so its plugins aren't called either, and hooks are only told with `onReplay`. Its undo is known again, because the flow itself runs
again. So if a later step fails after a crash, the steps from before the crash are undone too. The same goes for flows side by side.

Put work that takes time into a step, even when it only reads something. A flow that is cancelled, or that stops because one beside
it failed, doesn't wait for other work. So the saved steps after that work are not undone after a crash.

## Encrypting what is saved

Outputs can hold private data, and errors too. `withCodec` turns everything into something else before the platform saves it, and
back when a run carries on:

<!-- docs/samples/saving/encrypt.ts -->

```ts
const encryption: Codec = {
  async encode(value) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const text = new TextEncoder().encode(JSON.stringify(value));
    const secret = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, text);
    return Buffer.concat([iv, new Uint8Array(secret)]).toString('base64');
  },
  async decode(payload) {
    const bytes = Buffer.from(String(payload), 'base64');
    const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
    return JSON.parse(new TextDecoder().decode(text));
  },
};

await placeOrder(order, { context, journal: withCodec(cloudflare(event, step), encryption) });
```

Names of steps stay readable, so keep private data out of them. The input of the run goes to the platform without flow-wing, so
encrypt that before you start the run.

## What your steps need

- **Safe to repeat.** If the process dies after the work and before its output is saved, the step runs again. So send the
  [`idempotencyKey`](failures.md#trying-again) of the step with a charge, and the payment service does it only once.
  Every platform has this limit.
- **The same order after a restart.** The flow itself runs again from its start, and only the steps are skipped. So it has to call
  its steps in the same order. Put anything that changes between two runs into a step, such as the current time or a random number.
- **A flow of their own**, if some steps depend on each other and run at once with others. Otherwise the order can change with how
  fast each one is.
- **No steps inside a step.** Don't call `run` in a step. Once that step is saved, it doesn't run again after a crash, so the run
  doesn't know of the steps inside it and can't undo them. Make it a flow.

## Waiting for days

Let the platform wait, because it can stop the process meanwhile. Put its function into the context, and the flow stays the same on
each platform:

<!-- docs/samples/saving/wait-for-days.ts -->

```ts
const DAY = 24 * 60 * 60 * 1000;

interface Services {
  sleep(name: string, ms: number): Promise<void>; // on Cloudflare: (name, ms) => step.sleep(name, ms)
}

const invoice = flow('invoice', async (order: Order, { run, context }: FlowScope<Services>) => {
  await run(sendInvoice, order);
  await context.sleep('before the reminder', 3 * DAY);
  if (!(await run(isPaid, order))) await run(sendReminder, order);
});
```

<!-- website: own-store.md --><!-- /website -->
