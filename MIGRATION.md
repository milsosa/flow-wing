# Coming from version 1 or 2

Versions 1 and 2 have the same API. Version 3 is a rewrite and shares nothing with it. This is one
flow in both. It loads a user and their orders at once, and then makes a summary.

Before:

```js
const flow = require('flow-wing');

const load = flow.parallel(
  {
    user: (ctx) => ctx.db.loadUser(ctx.id),
    orders: (ctx) => ctx.db.loadOrders(ctx.id),
  },
  { name: 'load' },
);

const describe = (ctx, { user, orders }) => `${user.name}: ${orders.length} orders`;

const summary = flow.waterfall([load.asTask('load'), describe], { name: 'summary' });

const { results } = await summary.run({ db, id: 7 });
```

Now:

```ts
import { flow, type FlowScope, type Scope } from 'flow-wing';

interface Services {
  db: Db;
}

const loadUser = (id: number, { context }: Scope<Services>) => context.db.loadUser(id);
const loadOrders = (id: number, { context }: Scope<Services>) => context.db.loadOrders(id);

const summary = flow('summary', async (id: number, { run }: FlowScope<Services>) => {
  const [user, orders] = await Promise.all([run(loadUser, id), run(loadOrders, id)]);
  return `${user.name}: ${orders.length} orders`;
});

const text = await summary(7, { context: { db } });
```

What changed:

- A flow is one async function that calls its steps with `run`. Between them you write ordinary code.
- You call a flow like any function, and it gives the result itself, not `{ results, errors, context }`.
- A step gets its input first. The context comes second, with the `signal` and more.
- The input no longer travels in the context, so TypeScript can check it from step to step.

## Everything that has a counterpart

In the right column, `a` and `b` are steps, and `run` comes from the flow around them.

| Before                                            | Now                                                 |
| ------------------------------------------------- | --------------------------------------------------- |
| `flow.waterfall([a, b])`                          | `await run(b, await run(a, input))`                 |
| `flow.parallel({ a, b })`                         | `await Promise.all([run(a, input), run(b, input)])` |
| `flow.series([a, b])`                             | `await run(a, input)`, then `await run(b, input)`   |
| `{ concurrency }`                                 | `each(step, { concurrency })`, for a list of items  |
| `(ctx, input) => ...`                             | `(input, { context }) => ...`                       |
| `.run(ctx)` giving `{ results, errors, context }` | `summary(input, { context })` giving the result     |
| `abortOnError: false`                             | `asResult(step)`                                    |
| `.asTask()`, `Task.create()`                      | not needed, flows and functions are steps           |
| callback tasks                                    | `util.promisify`                                    |
| `TaskError` (VError)                              | `FlowError`, with `path` and `cause`                |
