import type { DatabaseSync } from 'node:sqlite';
import type { SaveWith } from 'flow-wing';

/** Keeps each step of a run in SQLite, under its name. */
export function saveIn(db: DatabaseSync, runId: string): SaveWith {
  db.exec('CREATE TABLE IF NOT EXISTS steps (run TEXT, name TEXT, result TEXT, PRIMARY KEY (run, name))');
  const find = db.prepare('SELECT result FROM steps WHERE run = ? AND name = ?');
  const add = db.prepare('INSERT INTO steps VALUES (?, ?, ?)');

  return async (name, work) => {
    const row = find.get(runId, name);
    if (row) return JSON.parse(String(row.result)).output;
    const output = await work();
    const result = JSON.stringify({ output });
    add.run(runId, name, result);
    return JSON.parse(result).output; // as it will come back
  };
}
