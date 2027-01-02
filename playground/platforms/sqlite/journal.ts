import type { DatabaseSync } from 'node:sqlite';
import type { Journal } from '@flow-wing/core';

/** Keeps each step of a run in SQLite, under its position. The name next to it tells if the code has changed since. */
export function journalIn(db: DatabaseSync, runId: string): Journal {
  const find = db.prepare('SELECT name, result FROM steps WHERE run = ? AND position = ?');
  const add = db.prepare('INSERT INTO steps VALUES (?, ?, ?, ?)');
  let changed: Error | undefined;

  return {
    id: runId,
    async record({ name, position }, work) {
      // From here on nothing runs, not even an undo: this code doesn't know what the run has done
      if (changed) throw changed;
      const row = find.get(runId, position);
      if (row && row.name !== name) {
        throw (changed = new Error(`The code has changed since this run started: "${name}" was "${row.name}"`));
      }
      if (row) return JSON.parse(String(row.result));
      const result = JSON.stringify(await work());
      add.run(runId, position, name, result);
      return JSON.parse(result); // as it will come back
    },
  };
}
