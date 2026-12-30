# Examples

Both run offline, with no build step, on Node 22.18 or later:

```bash
npm install
node examples/signup.ts
node examples/payments.ts
```

- [signup.ts](signup.ts): piping, nested flows, `all`, `each`, `attempt`, shared context and cancelling.
- [payments.ts](payments.ts): choosing a branch with [ts-pattern](https://github.com/gvergnaud/ts-pattern), and matching on failures.
