# Extending flow-wing

Three things can be added from outside, and each has one job:

| To                     | Use       | It can                                                                                                    |
| ---------------------- | --------- | --------------------------------------------------------------------------------------------------------- |
| see what happens       | `hooks`   | only watch. See [Hooks](hooks.md)                                                                         |
| change how steps run   | `plugins` | make a step wait, skip it, or run it somewhere else. See [below](#plugins)                                |
| carry on after a crash | `journal` | save what each step did, and give it back. See [Giving a run a journal](saving.md#giving-a-run-a-journal) |

Plugins belong to the flow, so you name them in `createFlow`. Hooks and the journal belong to the app that runs it, so you give them
to the [runner](running.md), which uses them for every run. You can also give them to a single run.

> [!TIP]
> For something special around one step, you need none of them. Put the step in a small flow, as in
> [Carrying on](failures.md#carrying-on).

## Plugins

A plugin adds an option that any step can use, such as a limit, a lock or a cache. The app names it in `createFlow`:

<!-- docs/samples/extending/limit-and-cache.ts -->

```ts
const flow = createFlow({
  retry: { attempts: 3 },
  plugins: { limit: limits(), cache: caching(new Map()) },
});

// Our customer service accepts 10 calls per second. Every step that calls it shares this limit
const customerServiceLimit = callsPerSecond(10);

const invoice = flow('invoice', async (id: string, { run }) => {
  const order = await run(loadOrder, id);
  const customer = await run(loadCustomer, order, {
    cache: ({ customerId }) => customerId, // a customer that was loaded before is not loaded again
    limit: customerServiceLimit, // waits for its turn
  });
  return run(sendInvoice, { order, customer });
});
```

A limit has two parts:

- **`limits()` is the plugin.** You add it once to `createFlow`, and every flow made with that `flow` can use it. It gives
  steps the `limit` option, and makes each try wait for its turn.
- **`customerServiceLimit` is one limit.** It decides whose turn it is. Steps that use the same one share its 10 calls per second,
  and another service gets a limit of its own.

`limits`, `callsPerSecond` and `caching` are not part of flow-wing. They are [written below](#writing-one).

A step gives a value, or a function of its input. The options go on `run` and `flow`, beside `timeout` and `retry`. An option
without its plugin is a type error, and so is a value of another type.

`each` doesn't take them. To give each item its own option, put the step in a small flow. Here a plugin named `lock` lets only one
withdrawal at a time touch an account:

<!-- docs/samples/extending/lock.ts -->

```ts
const withdrawAll = flow('withdrawAll', (withdrawals: Withdrawal[], { run }) =>
  run(each(flow('withdrawOne', withdraw, { lock: ({ account }) => account })), withdrawals),
);
```

A flow that declares a context names the plugins too, so that TypeScript knows their options:

<!-- docs/samples/extending/with-context.ts -->

```ts
const plugins = { limit: limits() };
const flow = createFlow({ plugins });

const importCustomer = flow('importCustomer', async (id: string, { run }: FlowScope<{ db: Db }, typeof plugins>) => {
  const customer = await run(fetchCustomer, id, { limit: customerServiceLimit }); // the limit from above
  await run(saveCustomer, customer); // uses the database from the context
});
```

Make such a flow with the `flow` of your `createFlow`. TypeScript doesn't notice if you use the plain `flow` by mistake, and called on
its own, that one ignores the options of plugins.

flow-wing has no plugins of its own.

> [!NOTE]
> The plugin API is experimental and can still change in a minor version.

### Writing one

A plugin is a plain object, so its package doesn't need flow-wing to run. These are the limit and the cache from above:

<!-- docs/samples/extending/plugins.ts -->

```ts
import type { Plugin } from '@flow-wing/core'; // only a type, nothing is loaded

// What a step gives as its limit
export interface Limit {
  take(): Promise<void>; // resolves when it is your turn
}

// Makes one limit, which knows when the next turn is
export const callsPerSecond = (calls: number): Limit => {
  let nextTurn = 0;
  return {
    async take() {
      const turn = Math.max(nextTurn, Date.now());
      nextTurn = turn + 1000 / calls;
      await new Promise((resolve) => setTimeout(resolve, turn - Date.now()));
    },
  };
};

// The plugin. It only waits for the limit that a step gives
export const limits = (): Plugin<Limit> => ({
  priority: 100,
  async attempt(limit, step) {
    await limit.take(); // every try waits for its turn
    return step.execute();
  },
});

export const caching = (saved: Map<string, unknown>): Plugin<string> => ({
  priority: 300,
  skipUndo: true, // an undo must run, and not get the saved output of its step
  async run(key, step) {
    if (saved.has(key)) return step.resolveWith(saved.get(key));
    const output = await step.execute();
    saved.set(key, output);
    return output;
  },
});
```

A plugin can have:

| Property   | Meaning                                                                                          |
| ---------- | ------------------------------------------------------------------------------------------------ |
| `run`      | goes around the step with all its tries. For a cache or a lock                                   |
| `attempt`  | goes around each try, before its time starts. For a limit or a circuit breaker                   |
| `skipUndo` | `true` leaves out the undo of a step. Otherwise an undo gets the same plugin options as its step |
| `priority` | the highest goes around the others. 0 by default                                                 |

Both functions get the value of the option, and the `step`. It has the `options` of the step, [what a hook is
told about it](hooks.md#what-a-hook-is-told), such as its `name` and `input`, and:

| Method                | What it does                                                                                                                                                                                                                  |
| --------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `execute(signal)`     | runs the step, or one try of it in `attempt`. The signal is optional, and can stop it                                                                                                                                         |
| `resolveWith(output)` | gives an output from somewhere else, instead of running the step                                                                                                                                                              |
| `waitUntilEnded()`    | resolves when the step has really stopped working, even after a timeout, so a lock can wait for it. After the flow gives up on the step, it waits at most the closest `timeout` around it once more, or 5 seconds without one |

### Several plugins

- A plugin is only called for the steps that have its option.
- A value that is itself a function has to come from a function: `{ pool: () => pool }`.
- `priority` decides the order, and not the order in which you write them. If two plugins that meet have the same one, `createFlow`
  fails and names both. To change it, copy the plugin: `lock: { ...locks(), priority: 350 }`.
- A flow with plugins fits inside another one only if both have the same plugins, no more and no fewer. That means the same objects
  under the same names: calling `locks()` twice makes two plugins, which don't know of each other's locks. Otherwise the inner
  flow fails with a clear error, because it could charge a card without its lock. A flow without plugins fits anywhere.

## The order around a step

It is always the same, from the outside in:

1. `asResult` turns the failure into a value, and the undo runs, once everything below has given up.
2. The [`journal`](saving.md): what it recorded is used, and nothing below runs. A flow itself isn't recorded, so its plugins and
   hooks are called again after a crash.
3. The `run` of plugins, and inside it the hooks. So hooks aren't told about a step whose output comes from a cache.
4. `retry`.
5. The `attempt` of plugins. Waiting for a turn doesn't use up the time of a try.
6. `timeout`, so each try gets the full time.
7. Your function.

For another order, [put one flow inside another](failures.md#set-it-once).

## Attaching metadata

A flow can carry facts about itself as `meta`, for code that offers flows to others, such as an MCP server with its list of tools.
flow-wing makes no use of it. The code that reads it decides what it has to hold, and a flow without that is a type error:

<!-- docs/samples/extending/meta.ts -->

```ts
interface ToolMeta {
  readonly description: string;
  readonly destructive: boolean;
}

const describe = ({ meta }: { readonly meta: ToolMeta }) => ({
  description: meta.description,
  annotations: { destructiveHint: meta.destructive },
});

const refund = flow('refund', refundOrder, { meta: { description: 'Refunds an order', destructive: true } });

server.registerTool(
  refund.name,
  { ...describe(refund), inputSchema: { orderId: z.string() } },
  async (input, { signal }) => ({ content: [{ type: 'text', text: await refund(input, { signal }) }] }),
);
```
