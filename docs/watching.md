# Watching a run

How to see what a flow does: in your console, in your logs, or in traces and metrics.

`logTo(console)` logs a line for every step when it ends. Any logger with `info` and `error` works, such as pino. Set it once for
all runs of your app, or for one run:

<!-- docs/samples/watching/log-to.ts -->

```ts
const runner = createRunner({ hooks: logTo(console) }); // every run

await placeOrder(order, { hooks: logTo(console) }); // this run
```

```
ok        placeOrder > reserveStock (12 ms)
failed    placeOrder > chargeCard (85 ms): card declined
ok        placeOrder > undo reserveStock (9 ms)
failed    placeOrder (107 ms)
```

## Hooks

`logTo` is a small [hook](../packages/core/src/log-to.ts). You can write your own, which is told when a step starts and ends. Nested steps,
undos and the flow itself are included:

<!-- docs/samples/watching/own-hook.ts -->

```ts
const log: Hook = {
  onEnd: ({ path, kind }, { ok, ms }) => console.log(ok ? 'ok' : 'failed', kind, path.join(' > '), ms),
};

await placeOrder(order, { hooks: log });
```

- `onStart(step)` gets the step's `name`, its `path`, the `input`, and the `kind`, which is `step` or `undo`.
- `onEnd(step, result)` gets the same `step` object, and `{ ok: true, value, ms }` or `{ ok: false, error, ms }`. A failure that
  `asResult` turned into a value also has `handled: true`.
- `onFail(step, error)` is called for each failure, after the last try. See [Reporting failures](#reporting-failures).
- `when(step)` chooses the steps that the hook is told about. Without it, it is told about every step.
- Hooks only watch. They can't change, delay or fail a step, so a flow does the same with or without them.
- A hook that fails doesn't affect the run or the process. Its error goes to `console.error`, even when the hook is async. To send
  it somewhere else, catch it in the hook.
- `runInside(step, call)` is for tools that keep track of what is running, such as tracing with `AsyncLocalStorage`. Most hooks
  don't need it.
- `onRetry(step, { error, failures, delay })` is called when a try failed and the step will be tried again. `onStart` and `onEnd` are
  called once, however many tries a step needs.
- `onReplay(step, result)` is called instead of `onStart` and `onEnd` when a step doesn't run, because its [journal](saving.md) gave
  back how it ended before a crash.
- Hooks can also [join a run](running.md#joining-a-run) that has started.
- The hooks of the [runner](running.md) and those of the run are both told.

### Reporting failures

`onFail` is called for the step that failed, for each flow around it, and for an undo that failed. It isn't called for a try that is
repeated, a cancelled step, or a failure that `asResult` turned into a value. This reports each failed run once:

<!-- docs/samples/watching/report-failures.ts -->

```ts
const sentry: Hook = {
  when: ({ path }) => path.length === 1, // the flow itself. The path of the error names the step
  onFail: (_, error) => Sentry.captureException(error),
};
```

### Different hooks for different steps

<!-- docs/samples/watching/some-steps.ts -->

```ts
const hooks: Hook[] = [
  logTo(console), // every step
  { when: ({ name }) => name === 'chargeCard', onEnd: alertOnDecline }, // a function of your own, for one step
  { ...openTelemetry(), when: ({ path }) => path.length <= 2 }, // the flow and its own steps, nothing deeper
];
```

### What to log where

Use a hook for what is the same for every step: that it ran, how long it took, whether it failed. Log inside a step what only
that step knows, with a logger from `context`:

<!-- docs/samples/watching/log-in-step.ts -->

```ts
const chargeCard = async (order: Order, { context }: Scope<Services>) => {
  const answer = await context.payments.charge(order);
  context.log.info({ orderId: order.id, paymentCode: answer.code }, 'charged');
};

await placeOrder(order, { context, hooks: [logTo(console), openTelemetry()] }); // one hook, or several
```

## OpenTelemetry

If your app already uses [OpenTelemetry](https://opentelemetry.io/docs/languages/js/getting-started/nodejs/), install
`@flow-wing/otel` and pass `openTelemetry()` as `hooks`. It needs `@opentelemetry/api`, which such an app has:

```bash
npm install @flow-wing/otel
```

<!-- docs/samples/watching/open-telemetry.ts -->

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
