# Flow-wing [![Build Status](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml/badge.svg)](https://github.com/milsosa/flow-wing/actions/workflows/ci.yml)

> Composable async flows that are resilient, undoable, cancellable and traceable

**Version 3 is being built.** The [plan](https://github.com/milsosa/flow-wing/issues/25) says what it will do. It is a
rewrite, and shares no API with version 2.

## Flows

A **step** is any function. A **flow** is an async function made of steps, so a flow can be a step of another flow.

`flow<Input, Context>(name)` starts an empty flow, and `.pipe(step)` adds a step that gets the previous output. It returns a
new flow and leaves the old one alone, so you can branch from a common start.

```ts
const signup = flow<string, { db: Db }>('signup')
  .pipe(parseEmail)
  .pipe('create user', (email, { context }) => context.db.createUser(email));

const user = await signup('jane@example.com', { context: { db } });
```

A step is called as `step(input, scope)`. `scope` has:

|                    |                                                          |
| ------------------ | -------------------------------------------------------- |
| `context`          | the value the caller passed as `context`                 |
| `path`             | where the step sits, such as `['signup', 'create user']` |
| `signal`           | an `AbortSignal`, to pass on to `fetch` and friends      |
| `run(step, input)` | calls another step from inside this one                  |

Steps are labelled by function name. Minifiers change those, so pass a name, `.pipe('create user', fn)`,
when the label matters.

## Running steps together

```ts
all({ user: loadUser, posts: loadPosts }); // same input to each, gives { user, posts }
each(loadUser, { concurrency: 5 }); // one call per item of an array, keeps the order
```

The first failure rejects the flow straight away and aborts the others.

## Failures

A flow rejects with a `FlowError`. Its `path` names the step that failed, and `cause` is the original error.

## Cancelling

```ts
await signup(email, { context, signal: AbortSignal.timeout(5000) });
```

The flow rejects at once, and the error names the step that was running. JavaScript can't stop a function from outside, so
that step carries on in the background unless it uses `signal`. Pass it on wherever you can, as in `fetch(url, { signal })`.

Steps that were started with `run` never outlive the step that started them. When it ends or fails, those that are still
running are cancelled.

## Development

It needs Node 22.12 or later. `npm test`, `npm run typecheck` and `npm run lint` check the source. `npm run test:package`
builds the package, installs it into an empty project and uses it from there.
