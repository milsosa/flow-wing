// Two places to keep the answers. Another database takes the same two functions.
import { DatabaseSync } from 'node:sqlite';
import type { Store } from './durable.ts';

/** For tests. It lasts as long as the process. */
export function inMemory(): Store {
  const runs = new Map<string, Map<string, string>>();
  return {
    load: async (runId) => new Map(runs.get(runId)),
    save: async (runId, step, answer) => {
      runs.set(runId, new Map(runs.get(runId)).set(step, answer));
    },
  };
}

/** One file, and no server. */
export function sqlite(file: string): Store {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE IF NOT EXISTS answers (run TEXT, step TEXT, answer TEXT, PRIMARY KEY (run, step))');
  const select = db.prepare('SELECT step, answer FROM answers WHERE run = ? ORDER BY rowid');
  const insert = db.prepare('INSERT INTO answers (run, step, answer) VALUES (?, ?, ?)');
  return {
    load: async (runId) => new Map(select.all(runId).map(({ step, answer }) => [String(step), String(answer)])),
    save: async (runId, step, answer) => void insert.run(runId, step, answer),
  };
}
