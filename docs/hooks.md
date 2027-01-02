# Hooks

A hook is told what your flows do: that a step starts, is tried again, ends or fails. Use hooks for logs, metrics, traces and alerts,
or to show how far a run is. A hook is a plain object with a function for each moment that you want to know about:

<!-- docs/samples/hooks/own-hook.ts -->

```ts
const log: Hook = {
  onEnd: ({ path, kind }, { ok, ms }) => console.log(ok ? 'ok' : 'failed', kind, path.join(' > '), ms),
};

await placeOrder(order, { hooks: log });
```

A hook only watches. To change how a step runs, such as letting it wait for its turn, use a [plugin](extending.md#plugins).

## What a hook is told

| Function                                    | Is called                                                                                                                        |
| ------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| `onStart(step)`                             | when a step starts                                                                                                               |
| `onRetry(step, { error, failures, delay })` | when a try failed and the step will be tried again                                                                               |
| `onEnd(step, result)`                       | when a step has ended, once, however many tries it needed                                                                        |
| `onFail(step, error)`                       | after `onEnd`, when a step failed for good. See [Reporting failures](#reporting-failures)                                        |
| `onReplay(step, result)`                    | instead of `onStart` and `onEnd`, when a step doesn't run because its [journal](saving.md) gave back how it ended before a crash |

Nested steps, undos and the flow itself are included.

- **The step** has a `name`, its `path`, its `input`, and its `kind`, which is `step` or `undo`. It also has the `id` of the run, its
  own `idempotencyKey`, and its `signal`: if `signal.aborted` is true in `onEnd`, a step that failed was cancelled. All functions get
  the same object.
- **The result** is `{ ok: true, value, ms }` or `{ ok: false, error, ms }`. A failure that `asResult` turned into a value also has
  `handled: true`. `onReplay` gets neither `ms` nor `handled`, because the step didn't run.

Two more functions are not about a moment:

- `when(step)` chooses the steps that the hook is told about. Without it, it is told about every step.
- `runInside(step, call)` is for tools that keep track of what is running, such as tracing with `AsyncLocalStorage`. Most hooks
  don't need it.

## What a hook can't do

- **It has no say in the run.** What it returns is ignored, and the run doesn't wait for a hook that is async.
- **It can't break the run.** If a hook fails, its error goes to `console.error`, even when the hook is async. To send it somewhere
  else, catch it in the hook.

> [!WARNING]
> Inputs and outputs are the real objects and not copies, so only read them.

## Where to put hooks

Give them to the [runner](running.md) for all runs of your app, or to one run. A run that the runner starts tells the hooks of both:

<!-- docs/samples/hooks/log-to.ts -->

```ts
const runner = createRunner({ hooks: logTo(console) }); // every run

await runner.run(placeOrder, order, { hooks: openTelemetry() }); // this run, which is logged too
```

Hooks can also [join a run](running.md#joining-a-run) that has started.

Pass a list for several hooks. With `when`, each can have its own steps:

<!-- docs/samples/hooks/some-steps.ts -->

```ts
const hooks: Hook[] = [
  logTo(console), // every step
  { when: ({ name }) => name === 'chargeCard', onEnd: alertOnDecline }, // a function of your own, for one step
  { ...openTelemetry(), when: ({ path }) => path.length <= 2 }, // the flow and its own steps, nothing deeper
];
```

## Logging

`logTo(console)` logs a line for every step when it ends. It is a small [hook](../packages/core/src/log-to.ts) that comes with
flow-wing. Any logger with `info` and `error` works, such as pino:

```
ok        placeOrder > reserveStock (12 ms)
failed    placeOrder > chargeCard (85 ms): card declined
ok        placeOrder > undo reserveStock (9 ms)
failed    placeOrder (107 ms)
```

Use a hook for what is the same for every step: that it ran, how long it took, whether it failed. Log inside a step what only
that step knows, with a logger from `context`:

<!-- docs/samples/hooks/log-in-step.ts -->

```ts
const chargeCard = async (order: Order, { context }: Scope<Services>) => {
  const answer = await context.payments.charge(order);
  context.log.info({ orderId: order.id, paymentCode: answer.code }, 'charged');
};

await placeOrder(order, { context, hooks: [logTo(console), openTelemetry()] }); // one hook, or several
```

## Reporting failures

`onFail` is called for the step that failed, for each flow around it, and for an undo that failed. It isn't called for a try that is
repeated, a cancelled step, a failure that `asResult` turned into a value, or one that the journal gave back. This reports each failed
run once:

<!-- docs/samples/hooks/report-failures.ts -->

```ts
const sentry: Hook = {
  when: ({ path }) => path.length === 1, // the flow itself. The path of the error names the step
  onFail: (_, error) => Sentry.captureException(error),
};
```

## Metrics

With OpenTelemetry, the [hook below](#opentelemetry) measures every step. With another tool, a small one of your own is enough. This one
is for [prom-client](https://github.com/siimon/prom-client), which Prometheus reads:

<!-- docs/samples/hooks/measure.ts -->

```ts
const duration = new Histogram({ name: 'step_seconds', help: 'How long a step took', labelNames: ['step', 'ok'] });

const measure: Hook = {
  onEnd: ({ path }, { ok, ms }) => duration.observe({ step: path.join('.'), ok: String(ok) }, ms / 1000),
};
```

## OpenTelemetry

If your app already uses [OpenTelemetry](https://opentelemetry.io/docs/languages/js/getting-started/nodejs/), install
`@flow-wing/otel` and pass `openTelemetry()` as `hooks`. It needs `@opentelemetry/api`, which such an app has:

```bash
npm install @flow-wing/otel
```

<!-- docs/samples/hooks/open-telemetry.ts -->

```ts
import { openTelemetry } from '@flow-wing/otel';

await placeOrder(order, { hooks: openTelemetry() });
```

This measures every step the way you would measure an API endpoint:

- **Metrics:** `flow.step.duration` records how long each step takes, in seconds. The same metric counts the calls, and the
  failures by `error.type`, so you can chart the rate, the errors and the 95th percentile of any step, and set alerts on them.
  A failure that `asResult` turned into a value counts too, with `flow.handled` set, so that alerts can leave it out.
  A cancelled step is not a failure. It has `flow.cancelled` set instead.
- **Traces:** every step becomes a span, nested like the steps are.

To name spans your way, pass `openTelemetry({ spanName: ({ path }) => path.join('.') })`.

Sampling is up to your OpenTelemetry setup. A sampler can decide by step, because it gets the step's path as `flow.step`. To
keep every trace that has a failure, use tail sampling in the collector, because a failure is only known at the end. The
metrics count every call, sampled or not.

What a step calls, such as an instrumented `fetch` or database client, shows up inside its span. A failed step has the
error's message. Inputs and outputs are left out, because they may be private. From there the data goes wherever your app
sends it, such as Prometheus, Grafana, Honeycomb or Datadog.
