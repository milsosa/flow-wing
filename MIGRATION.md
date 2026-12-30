# Coming from v2

Version 3 is a rewrite and shares no API with v2.

| v2                                                | v3                                        |
| ------------------------------------------------- | ----------------------------------------- |
| `flow.waterfall([a, b])`                          | `flow().pipe(a).pipe(b)`                  |
| `flow.parallel({ a, b }, { concurrency })`        | `all({ a, b }, { concurrency })`          |
| `flow.series([a, b])`                             | `all({ a, b }, { concurrency: 1 })`       |
| `(ctx, input) => ...`                             | `(input, { context }) => ...`             |
| `.run(ctx)` giving `{ results, errors, context }` | `f(input, { context })` giving the result |
| `abortOnError: false`                             | `attempt(step)`                           |
| `.asTask()`, `Task.create()`                      | not needed, flows and functions are steps |
| callback tasks                                    | `util.promisify`                          |
| `TaskError` (VError)                              | `FlowError`, with `path` and `cause`      |
