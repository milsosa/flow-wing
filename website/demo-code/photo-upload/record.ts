// Sends real requests to the endpoint, makes a service fail each time, and writes what happened to photo-upload-runs.json for the page.
import { writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { serve } from '@hono/node-server';
import { placeEvents } from '../../src/browser/flow-events.js';
import { flows } from '../../src/browser/flows/photo-upload.js';
import { lines, restart, steps } from './recorder.ts';
import { app } from './server.ts';
import { close, files, records, trouble } from './stand-ins.ts';

const server = serve({ fetch: app.fetch, port: 0 });
await sleep(100);
const url = `http://localhost:${(server.address() as AddressInfo).port}/photos`;

const visit = async (signal?: AbortSignal) => {
  files.clear();
  records.clear();
  restart();
  const began = performance.now();
  let answer: string;
  try {
    const response = await fetch(url, { method: 'POST', body: new Uint8Array(50_000), signal: signal ?? null });
    answer = `${response.status} ${JSON.stringify(await response.json()).replace(/"id":"[^"]+"/, '"id":"7f3c…"')}`;
  } catch {
    answer = 'nobody is waiting for it';
  }
  const answeredAt = performance.now() - began;
  await sleep(700); // cleaning up after a visitor who left
  return {
    answer,
    answeredAt: Math.round(answeredAt),
    files: files.size,
    records: records.size,
    log: [...lines],
    events: placeEvents(steps, flows[0]),
  };
};

const works = await visit();
trouble.scanner = 'hangs';
const slow = await visit();
trouble.database = 3;
const down = await visit();
const left = await visit(AbortSignal.timeout(800));
writeFileSync(process.argv[2]!, JSON.stringify({ works, slow, down, left }));
server.close();
close();
