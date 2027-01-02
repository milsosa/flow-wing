# @flow-wing/otel

[OpenTelemetry](https://opentelemetry.io/) traces and metrics for [flow-wing](https://github.com/milsosa/flow-wing). Needs `@opentelemetry/api` alongside `flow-wing`.

```bash
npm install flow-wing@beta @flow-wing/otel@beta @opentelemetry/api
```

```ts
import { openTelemetry } from '@flow-wing/otel';

await placeOrder(order, { hooks: openTelemetry() });
```

See the [watching guide](https://github.com/milsosa/flow-wing/blob/main/docs/watching.md) for the spans, the `flow.step.duration` metric, custom span names, and sampling.
