# Examples

They run offline, with no build step, on Node 22.18 or later:

```bash
npm install
node examples/signup.ts
node examples/checkout.ts
node examples/hold-trip.ts
node examples/orders/demo.ts
node examples/durable/demo.ts
```

- [signup.ts](signup.ts): piping, nested flows, `all`, `each`, `attempt`, shared context and cancelling.
- [checkout.ts](checkout.ts): everything together, with branches, conditional retries and matching on failures through
  [ts-pattern](https://github.com/gvergnaud/ts-pattern). The [README](../README.md#all-of-it-together) has a diagram of it.
- [hold-trip.ts](hold-trip.ts): a flow in a web request. It asks several services at once, leaves out the slow ones, holds a
  flight and a hotel together, and stops when the customer closes the page.
- [orders/](orders/order.ts): closer to production. See below.
- [durable/](durable/durable.ts): a prototype of flows that carry on after a crash. See [below](#durable-flows).

## Orders

[orders/order.ts](orders/order.ts) handles an "order placed" message: reserve stock, charge the card, ship the parcel, and
publish how it ended. Every one of those calls can fail, hang, answer too late or be cut off by a crash.

[The tests](../test/orders/orders.test.ts) run it through all of that and check that every order ends in one of three ways:
shipped and charged once, cancelled with nothing left behind, or reported to a person. This picture is drawn from their
results:

![How an order ends when one of its steps goes wrong, and when two go wrong](../docs/order-failures.svg)

It uses well-known patterns, and the library only provides the first three:

| What goes wrong                                                            | What handles it                                                                           |
| -------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------- |
| A call fails for a moment                                                  | `retry`, with growing and random waits. A refusal, such as a declined card, isn't retried |
| A call never answers                                                       | `timeout`                                                                                 |
| A later step fails                                                         | `undo`, which cancels the order: a saga                                                   |
| It worked, but the answer got lost                                         | Calls are idempotent: they carry the order id, and repeating one changes nothing          |
| A charge arrives after its refund                                          | The bank remembers the refund and refuses the charge                                      |
| The process dies halfway                                                   | The broker delivers the message again, and the whole flow runs again                      |
| The new run doesn't get as far as the old one did                          | One undo cancels everything, not only the steps this run reached                          |
| The new run would ship while an old, slow cancellation is still on its way | Cancelling is recorded first, and an order that is being cancelled is never started again |
| An undo fails for a while                                                  | The message fails, so it is delivered and tried again later                               |
| The message arrives twice                                                  | A worker claims the order first. The claim runs out in case the worker dies               |
| A worker that lost its claim still tries to save                           | The save is refused                                                                       |
| Publishing fails, or the process dies before it                            | The outcome is saved first, and published again on the next delivery                      |
| An undo is refused                                                         | It stops there and publishes `OrderNeedsAttention`                                        |

What it relies on:

- The services keep the two promises in [services.ts](orders/services.ts). If yours can't, compare your records with theirs
  regularly to find what slipped through.
- An event can be published twice, so whoever listens has to ignore repeats.
- A claim lasts longer than a run can take. A process that freezes for longer than that and then wakes up could still cancel
  an order that another worker finished.
- The broker reports messages it gives up on, and keeps trying for longer than a claim lasts.

## Durable flows

[durable/durable.ts](durable/durable.ts) saves the answer of every step. If the process dies, start the run again with the
same id: steps that were done give their saved answer, and the rest runs. It is an `Engine`, so the flow itself is a normal one:

```ts
const tickets = await durable(bookTrip, sqlite('trips.db'))('trip-7', trip, { context });
```

To use another database, write a `Store`, which is two functions: `load` and `save`. [stores.ts](durable/stores.ts) has one
for memory and one for SQLite.

[The tests](../test/durable/durable.test.ts) kill a flow at every point, and then kill it again while it recovers. It always
ends the way it would have without the crashes, whether that is booked or undone.

What to know before you use it:

- **A step can run twice**, if the process dies after the step did its work and before the answer was saved. So steps have to be
  safe to repeat, as in the order example.
- Only steps with a name are saved. `run((id) => load(id), 7)` is a part of the step around it, so it runs again: write
  `run(load, 7)`.
- Only steps that don't call other steps are saved. The ones that do run again, so keep side effects out of them.
- Inputs and answers are saved as JSON, so a `Date` comes back as text. An error keeps its `name` and message, but not its class.
- If a step gets another input than before, because the flow or its input changed, it stops with an error instead of mixing the
  two.
- If the store fails, the run stops without undoing anything. Start it again later.
- A restart repeats what happened before, also when it depends on which step is done first, as in a `Promise.race`. A timer that
  isn't a step isn't saved, so to race against time, make the wait a step: `run(sleep, 5000)`. `timeout` is such a timer too, so
  leave it more time than a restart needs to read the saved answers.
- If a step was done before, and a changed flow no longer asks for it, the restart waits for a minute and then carries on. Set
  `patience` to change that.
- A cancelled run is undone, and that is final. To pause a run, stop the process.

Still missing for production: starting unfinished runs again by itself, making sure that only one process has a run, cleaning up
old runs, and waiting for days.
