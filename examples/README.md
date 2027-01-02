# Examples

They run offline, on Node 22.18 or later. [Install pnpm](https://pnpm.io/installation) first. `pnpm install` also builds the
library that they use:

```bash
pnpm install
node examples/signup.ts
node examples/checkout.ts
node examples/hold-trip.ts
node examples/orders/demo.ts
```

- [signup.ts](signup.ts): a flow with its steps, a flow inside a flow, steps at once, `each`, `asResult`, a shared context and
  cancelling.
- [checkout.ts](checkout.ts): everything together, with branches, conditional retries and matching on failures through
  [ts-pattern](https://github.com/gvergnaud/ts-pattern). There is [a picture of it](../docs/steps.md#choosing-a-step).
- [hold-trip.ts](hold-trip.ts): a flow in a web request. It asks several services at once, leaves out the slow ones, holds a
  flight and a hotel together, and stops when the customer closes the page.
- [orders/](orders/order.ts): closer to production, and [what it is built to survive](orders/README.md).
