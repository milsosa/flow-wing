# Carrying on after a crash

A flow lives in memory, so it is gone when its process dies. That is fine for work that takes a second and can start again. For work
that must finish, or that waits for days, run the flow on a platform that saves the output of each step. After a crash, the platform
starts the run again, and the steps that were done give back their saved output.

The flow stays the same. The run says with `saveWith` how its steps are saved:

<!-- docs/samples/saving/cloudflare.ts -->

```ts
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { cloudflare } from 'flow-wing/cloudflare';

// Cloudflare Workflows
export class OrderWorkflow extends WorkflowEntrypoint<Env, Order> {
  async run({ payload }: WorkflowEvent<Order>, step: WorkflowStep) {
    const context = { db: this.env.DB }; // whatever your steps need
    return placeOrder(payload, { context, saveWith: cloudflare(step) });
  }
}
```

`cloudflare` also turns off the retries of the platform, because flow-wing already tries again.

For any other platform, `saveWith` is one function. It gets a name and the work, and returns the output:

<!-- docs/samples/saving/dbos.ts -->

```ts
// DBOS, which saves to your Postgres database
await placeOrder(order, { context, saveWith: (name, work) => DBOS.runStep(work, { name }) });
```

## What is saved

- **Every function that you call with `run`**, with all its tries, and every undo. A flow itself is not saved, only the steps in it.
  So work that should survive a crash goes into a step.
- **Under a name of its own**, also in a loop: `pay > charge`, then `pay > charge #2`.
- **As plain data.** An output has to be the same when it comes back, so a `Date` or a class usually doesn't work. An error keeps its
  message, but not its class, so check what is wrong inside the step.

A saved step doesn't run again, so its plugins and hooks aren't called either.

## What your steps need

- **Safe to repeat.** If the process dies after the work and before its output is saved, the step runs again. So send an id with a
  charge, and the bank does it only once. Every platform has this limit.
- **The same order after a restart.** The flow itself runs again from its start, and only the steps are skipped. So it has to call
  its steps in the same order. Put anything that changes between two runs into a step, such as the current time or a random number.
- **A flow of their own**, if some steps depend on each other and run at once with others. Otherwise the order can change with how
  fast each one is.
- **No steps inside a step.** A saved step that calls `run` is an error. Make it a flow.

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
