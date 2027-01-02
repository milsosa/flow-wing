import { Hono } from 'hono';
import { createRunner, logTo } from '@flow-wing/core';
import { addPhoto } from './add-photo.ts';
import { logger, watch } from './recorder.ts'; // only to record

const runner = createRunner({ hooks: [logTo(logger), watch] });

export const app = new Hono();

app.post('/photos', async (c) => {
  const photo = { id: crypto.randomUUID(), bytes: await c.req.arrayBuffer() };
  // Stops the flow when the connection closes, or after 20 seconds
  const signal = AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(20_000)]);
  try {
    const added = await runner.run(addPhoto, photo, { signal });
    if (!added) return c.json({ error: 'This photo is not allowed' }, 422);
    return c.json({ id: photo.id }, 201);
  } catch {
    return c.json({ error: 'Please try again in a minute' }, 503);
  }
});
