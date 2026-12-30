# Examples

They run offline, with no build step, on Node 22.18 or later:

```bash
npm install
node examples/signup.ts
node examples/checkout.ts
node examples/orders.ts
```

- [signup.ts](signup.ts): piping, nested flows, `all`, `each`, `attempt`, shared context and cancelling.
- [checkout.ts](checkout.ts): everything together, with branches, conditional retries and matching on failures through
  [ts-pattern](https://github.com/gvergnaud/ts-pattern). The [README](../README.md#all-of-it-together) has a diagram of it.
- [orders.ts](orders.ts): closer to production, with an order that starts from an event, ignores duplicate messages, rolls
  back on failure, and publishes what happened.
