// Stand-ins for a scanner, a file storage and a database: a real HTTP server.
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

export const trouble = { scanner: '', database: 0 };
export const files = new Set<string>();
export const records = new Set<string>();

const services = createServer(async (request, response) => {
  request.resume();
  await once(request, 'end');
  const [, service = '', id = ''] = (request.url ?? '').split('/');
  const answer = (status: number) => response.writeHead(status).end();
  if (service === 'scanner') {
    if (trouble.scanner === 'hangs') return void (trouble.scanner = '');
    await sleep(300);
    return answer(200);
  }
  if (service === 'storage') {
    if (request.method === 'DELETE') return void (await sleep(150), files.delete(id), answer(200));
    files.add(id); // it has the bytes, also when nobody waits for the answer
    await sleep(900);
    return answer(200);
  }
  await sleep(120);
  if (trouble.database > 0) return void (trouble.database--, answer(500));
  if (request.method === 'DELETE') records.delete(id);
  else records.add(id);
  answer(200);
});
await once(services.listen(0, 'localhost'), 'listening');
process.env.SERVICES = `http://localhost:${(services.address() as AddressInfo).port}`;
export const close = () => (services.close(), services.closeAllConnections());
