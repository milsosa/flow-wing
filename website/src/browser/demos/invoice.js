// Runs the example of "Get started". The page runs the file that it shows, see as-function.js
import { performance, sleep } from '../clock.js';
import { placeEvents, recordTo } from '../flow-events.js';
import { asResult, createFlow, createRunner, logTo } from '@flow-wing/core';
import { flows } from '../flows/invoice.js';
import runFile from '../../../demo-code/invoice/invoice.ts?as-function';

async function play() {
  const began = performance.now();
  const now = () => performance.now() - began;
  const events = [];
  const log = [];
  const write = (text) => void log.push({ at: now(), text });
  const createWatchedRunner = ({ hooks }) =>
    createRunner({ hooks: [hooks, recordTo((event) => events.push(event), now)] });
  await runFile({
    asResult,
    createFlow,
    createRunner: createWatchedRunner,
    logTo,
    sleep,
    console: { log: write, info: write, error: write },
  });
  return {
    events: placeEvents(events, flows[0]),
    log,
    outcome: [{ at: now(), text: 'The email is sent, only without the logo.' }],
  };
}

export default { flows, play, cases: [{ title: 'Two services have trouble', run: {} }] };
