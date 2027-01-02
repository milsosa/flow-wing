## A store of your own

For work that must survive a crash, use a platform such as Cloudflare Workflows or DBOS. To see how it works, or for a small app on
one server, here is a store of your own. It keeps each step in SQLite, which Node has
built in:

```ts save.ts
import type { DatabaseSync } from 'node:sqlite';
import type { Journal } from '@flow-wing/core';

export function saveIn(db: DatabaseSync, runId: string): Journal {
  db.exec(`CREATE TABLE IF NOT EXISTS steps (
    run TEXT, position TEXT, name TEXT, result TEXT, PRIMARY KEY (run, position)
  )`);
  const find = db.prepare('SELECT name, result FROM steps WHERE run = ? AND position = ?');
  const add = db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)');
  let changed: Error | undefined;

  return {
    id: runId,
    async record({ name, position }, work) {
      // After a change nothing runs, not even an undo: the new code doesn't know what the old one did
      if (changed) throw changed;
      const row = find.get(runId, position);
      if (row && row.name !== name) throw (changed = new Error(`The flow has changed since run ${runId} started`));
      if (row) return JSON.parse(String(row.result));

      const result = JSON.stringify(await work()); // a failure is saved too, as plain data
      add.run(runId, position, name, result);
      return JSON.parse(result); // as it comes back after a crash
    },
  };
}
```

```ts
const runner = createRunner({ journal: (id) => saveIn(db, id) });

await runner.run(placeOrder, order, { id: order.id });
```

After a crash, call the flow again with the same id. The steps that were done give back their saved output, and the others run.

A saved step skips everything else too: its tries and its plugins. [Hooks](hooks.md#what-a-hook-is-told) are told with `onReplay`.

### When the flow changes while a run is open

Say a run has reserved and charged, then the app stops, and you deploy a changed flow before the run carries on:

| You changed                                          | What happens to the open run                             |
| ---------------------------------------------------- | -------------------------------------------------------- |
| a step that it hasn't reached yet                    | It carries on, with the new step                         |
| the name or the order of a done step                 | It stops with an error, and nothing runs                 |
| a step added before a done one, or moved into a flow | **Not always noticed.** Done steps can run again         |
| what a done step returns                             | It carries on with the old output. This is never noticed |

So don't rely on the check. Leave a flow as it is while runs of it are open, and add the changed one
[next to it](#changing-a-flow).

### What this store leaves out

- It doesn't notice by itself that a run was cut off. Your app has to call the flow again.
- It doesn't stop two servers from doing the same run.
- It saves plain data. A `Date` comes back as text.

A platform takes care of the first two. Your steps also have to follow [a few rules](#what-your-steps-need).
