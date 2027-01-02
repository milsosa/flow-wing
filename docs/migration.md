# Coming from previous versions

`@flow-wing/core` replaces the package `flow-wing`, whose versions 1 and 2 have almost the same API. It is a rewrite with its own
version numbers, and nothing of the old API stays the same. It needs Node.js 22.12 or later.

Both packages can be installed while you move one flow after another:

```bash
npm install @flow-wing/core
```

When no code uses the old package any more, remove it with `npm uninstall flow-wing`.

This is one flow in both. It loads a user and their orders at once, and then makes a summary.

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

<!-- docs/samples/migration/now.ts -->

```ts
import { flow, type FlowScope, type Scope } from '@flow-wing/core';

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
- When a step fails, the steps that run beside it are told to stop through their `signal`. Before, they
  kept running.
- `require` still works, but gives an object: `const { flow } = require('@flow-wing/core')`.

## Everything that has a counterpart

In the right column, `a` and `b` are steps, and `run` comes from the flow around them.

| Before                                                    | Now                                                                    |
| --------------------------------------------------------- | ---------------------------------------------------------------------- |
| `flow([a, b])`, `flow.series([a, b])`                     | `await run(a, input)`, then `await run(b, input)`                      |
| `flow.waterfall([a, b])`                                  | `await run(b, await run(a, input))`                                    |
| `flow.parallel({ a, b })`                                 | `await Promise.all([run(a, input), run(b, input)])`                    |
| `first.pipe(second)`, for flows and tasks                 | `await run(second, await run(first, input))`                           |
| `{ concurrency }`                                         | `each(step, { concurrency })`, for a list of items                     |
| `{ name: 'summary' }`                                     | `flow('summary', ...)`                                                 |
| `(ctx, input) => ...`                                     | `(input, { context }) => ...`                                          |
| `.run(ctx)` giving `{ results, errors, context }`         | `summary(input, { context })` giving the result                        |
| `abortOnError: false`, then `data.errors`                 | `asResult(step)`, which gives `{ ok, value }` or `{ ok, error }`       |
| `.asTask()`, `Task.create('load', load)`                  | not needed, flows and functions are steps                              |
| `Task.create('load', load, 'nl')`, with an extra argument | `run(load, { id, language: 'nl' })`, as part of the input              |
| callback tasks                                            | `(input) => promisify(load)(input)`, with `promisify` from `node:util` |
| `TaskError` (VError) with `err.cause()`                   | `FlowError` with `error.cause`, which is not a function                |
| `VError.info(err)`, with the task and the flow            | `error.path`, such as `['summary', 'loadUser']`                        |
| `DEBUG=flow-wing*`                                        | `createRunner({ hooks: logTo(console) })`                              |
