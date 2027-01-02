// The journal: this shop's own code, not a part of flow-wing. flow-wing calls `record` for each step, and this keeps what
// the step did in a small table. After a crash, `record` finds it there, and the step isn't run again.
import type { DatabaseSync } from 'node:sqlite';
import type { Journal } from '@flow-wing/core';

export function saveIn(db: DatabaseSync, runId: string): Journal {
  db.exec(
    'CREATE TABLE IF NOT EXISTS steps (run TEXT, position TEXT, name TEXT, result TEXT, PRIMARY KEY (run, position))',
  );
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
