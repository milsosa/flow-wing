import type { DatabaseSync } from 'node:sqlite';
import type { SaveWith } from 'flow-wing';

export const countSavedSteps = (db: DatabaseSync, runId: string) =>
  Number(db.prepare("SELECT count(*) AS steps FROM steps WHERE run = ? AND name <> 'version'").get(runId)!.steps);

/** Keeps each step of a run in SQLite, under its name. */
export function saveIn(db: DatabaseSync, runId: string): SaveWith {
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
