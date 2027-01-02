// Runs one order that is saved in a file. Its process is killed inside the step that is named
import { writeSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createFlow, createRunner } from '@flow-wing/core';
import { saveIn } from './save.ts';

const [file = '', kill] = process.argv.slice(2);
const step = (name: string, output: string) =>
  Object.defineProperty(
    async () => {
      writeSync(1, `${name}\n`);
      if (name === kill) process.kill(process.pid, 'SIGKILL');
      return output;
    },
    'name',
    { value: name },
  );
const order = createFlow()('order', async (_: void, { run }) => {
  await run(step('reserve', 'R'));
  await run(step('charge', 'C'));
  return run(step('ship', 'TRACK-1'));
});
const db = new DatabaseSync(file);
const runner = createRunner({ journal: (id) => saveIn(db, id) });
writeSync(1, `done: ${await runner.run(order, undefined, { id: '1' })}\n`);
