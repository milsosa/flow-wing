# Running flows in an app

A flow says what to do. A runner says how your app runs it: who watches, where steps are saved, and what happens when the app stops.
Make one for the whole app:

<!-- docs/samples/running/runner.ts -->

```ts
export const runner = createRunner({
  hooks: logTo(console), // watches every run
  journal: (id) => saveIn(db, id), // saves the steps of every run
});

await runner.run(placeOrder, order, { id: order.id, context: { db } });
```

- **`run`** takes a flow, its input, and the same options as calling the flow. TypeScript asks for the `context` if the flow needs one.
- **`hooks`** are told about every run. See [Hooks](hooks.md).
- **`journal`** gets the id of a run and returns its [journal](saving.md).
  <!-- website: own-save-in.md --><!-- /website -->Nobody can forget to save one run, or to encrypt it. On a platform that gives
  each run its own journal, such as Cloudflare, pass it to `run` instead.
- **`id`** is random if you leave it out, unless the run gets a `journal`. A runner with a `journal` needs an `id` for each run,
  such as the id of the order, so that it can carry on later.

What belongs to the steps stays with the flow: time limits, tries and plugins are set with [`createFlow`](failures.md#set-it-once).

## Without a runner

A flow is still an async function. In a test, a script or a small tool, call it: `await placeOrder(order, { context })`. Nothing is
watched or saved then, unless you pass `hooks` or a `journal`. Inside another flow, call it with that flow's `run`, as
[any step](steps.md#a-flow-is-a-step-too).

## Joining a run

Someone closes the page that shows the progress of their order, and comes back. `watch` lets hooks join a run that is going on:

<!-- docs/samples/running/watch.ts -->

```ts
const stop = runner.watch(order.id, {
  onStart: ({ name }) => send(`${name} started`),
  onEnd: ({ path }) => {
    if (path.length === 1) send('done'); // the flow itself
  },
});
if (!stop) send('not running'); // it has ended, or runs in another process
request.signal.addEventListener('abort', () => stop?.()); // the visitor left again, and the order carries on
```

They are told what happens from now on. All [hooks](hooks.md) can join, except `runInside`.

## Stopping the app

A new version of your app stops the old one, maybe in the middle of an order. `shutdown` ends the open runs first:

<!-- docs/samples/running/shutdown.ts -->

```ts
process.once('SIGTERM', () => runner.shutdown().then(() => process.exit()));
```

- New runs fail, and open ones get 5 seconds to end. `shutdown({ timeout: 20_000 })` gives them longer.
- Then the rest is cancelled and undone, and `shutdown` waits for that.
- A run with a journal is not cancelled, or each new version would undo it. Start it again with the same `id` when the app is back,
  and it carries on.
