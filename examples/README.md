# Examples

They run offline, with no build step, on Node 22.18 or later:

```bash
npm install
node examples/signup.ts
node examples/checkout.ts
node examples/hold-trip.ts
```

- [signup.ts](signup.ts): piping, nested flows, `all`, `each`, `settle`, shared context and cancelling.
- [checkout.ts](checkout.ts): everything together, with branches, conditional retries and matching on failures through
  [ts-pattern](https://github.com/gvergnaud/ts-pattern). The [README](../README.md#all-of-it-together) has a diagram of it.
- [hold-trip.ts](hold-trip.ts): a flow in a web request. It asks several services at once, leaves out the slow ones, holds a
  flight and a hotel together, and stops when the customer closes the page.
