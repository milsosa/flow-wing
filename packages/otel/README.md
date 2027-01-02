# @flow-wing/otel

[OpenTelemetry](https://opentelemetry.io/) traces and metrics for [flow-wing](https://github.com/milsosa/flow-wing). Needs `@opentelemetry/api` alongside `@flow-wing/core`.

```bash
npm install @flow-wing/core @flow-wing/otel @opentelemetry/api
```

```ts
import { openTelemetry } from '@flow-wing/otel';

await placeOrder(order, { hooks: openTelemetry() });
```

See the [hooks guide](https://github.com/milsosa/flow-wing/blob/main/docs/hooks.md) for the spans, the `flow.step.duration` metric, custom span names, and sampling.
