# Examples

They run offline, on Node 22.18 or later. [Install pnpm](https://pnpm.io/installation) first. `pnpm install` also builds the
library that they use:

```bash
pnpm install
node examples/signup.ts
node examples/checkout.ts
node examples/reserve-trip.ts
node examples/orders/demo.ts
```

- [signup.ts](signup.ts): a flow with its steps, a flow inside a flow, parallel steps, `each`, `asResult`, a shared context and
  cancelling.
- [checkout.ts](checkout.ts): everything together, with branches, conditional retries and matching on failures through
  [ts-pattern](https://github.com/gvergnaud/ts-pattern). There is [a picture of it](../docs/steps.md#choosing-a-step).
- [reserve-trip.ts](reserve-trip.ts): a flow in a web request. It queries several services in parallel, skips the slow ones, reserves a
  flight and a hotel together, and stops when the customer closes the page.
- [orders/](orders/order.ts): closer to production, and [what it is built to survive](orders/README.md).
