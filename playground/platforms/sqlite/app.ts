// A store of your own, for one server. The app itself finds the open runs when it starts.
import { DatabaseSync } from 'node:sqlite';
import { runFlow, type AppSettings, type Start } from '../../shared/run-flow.ts';
import { serveApp } from '../../shared/serve-app.ts';
import { countSavedSteps, saveIn } from './save.ts';

const settings = process.env as unknown as AppSettings;
const db = new DatabaseSync(process.env.DATABASE!);
db.exec('PRAGMA busy_timeout = 5000');
db.exec('CREATE TABLE IF NOT EXISTS runs (id TEXT PRIMARY KEY, kind TEXT, ended TEXT)');
db.exec('CREATE TABLE IF NOT EXISTS steps (run TEXT, name TEXT, result TEXT, PRIMARY KEY (run, name))');

const carryOn = async (run: Start) => {
  const ended = await runFlow(run, settings, saveIn(db, run.id), {
    anyOrder: true,
    savedSteps: countSavedSteps(db, run.id),
  }).then(
    (output) => ({ output }),
    (error: Error) => ({ error: error.message }),
  );
  db.prepare('UPDATE runs SET ended = ? WHERE id = ?').run(JSON.stringify(ended), run.id);
};
for (const run of db.prepare('SELECT id, kind FROM runs WHERE ended IS NULL').all())
  void carryOn(run as unknown as Start);

serveApp({
  async start(run) {
    db.prepare('INSERT OR IGNORE INTO runs (id, kind) VALUES (?, ?)').run(run.id, run.kind);
    void carryOn(run);
  },
  async ended({ id }) {
    const row = db.prepare('SELECT ended FROM runs WHERE id = ?').get(id);
    return row?.ended ? JSON.parse(String(row.ended)) : undefined;
  },
});
