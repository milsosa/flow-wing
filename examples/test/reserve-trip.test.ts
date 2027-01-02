import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { cases, reserved } from '../reserve-trip.ts';

it('reserves a trip, or nothing', () => {
  const { stdout, stderr } = spawnSync(process.execPath, ['examples/reserve-trip.ts'], { encoding: 'utf8' });
  const withoutLog = stdout.replace(/^(ok|failed|cancelled|handled) .*\n/gm, ''); // it has times, which differ
  expect(withoutLog).toBe(`One airline is too slow, so it is left out
  reserved Fly Two
  reserved Hotel Lisbon
  the customer sees: Fly Two and Hotel Lisbon for 320
No airline answers, so nothing is reserved
  the customer sees: Sorry, that trip is not available
The hotel is full, so the flight is released
  reserved Fly Two
  released Fly Two
  the customer sees: Sorry, that trip is not available
The customer closes the page, so the flight is released
  reserved Fly Two
  the customer is gone
  released Fly Two
`);
  expect(stderr).toMatch(/^failed +reserveTrip > findFlight .*: no airline answered$/m);
});

it('releases only what the same customer has reserved', async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  await cases['One airline is too slow, so it is left out']();
  const first = [...reserved];
  expect(first).toHaveLength(2);
  await cases['The hotel is full, so the flight is released'](); // the same flight, for another customer
  expect([...reserved]).toEqual(first);
  vi.restoreAllMocks();
});

it('is drawn with the code it has now', () => {
  const example = readFileSync('examples/reserve-trip.ts', 'utf8');
  const picture = readFileSync('docs/pictures/reserve-trip.svg', 'utf8');
  const lines = [...picture.matchAll(/monospace"[^>]*>([^<]+)</g)].map(([, line = '']) =>
    line.replace(/^\w+: /, '').replace('&gt;', '>'),
  );
  expect(lines).toHaveLength(6);
  for (const line of lines) expect(example).toContain(line);
});
