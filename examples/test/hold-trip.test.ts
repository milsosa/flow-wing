import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';

it('holds a trip, or nothing', () => {
  const output = execFileSync(process.execPath, ['examples/hold-trip.ts'], { encoding: 'utf8', stdio: 'pipe' });
  const withoutLog = output.replace(/^(ok|failed|cancelled|handled) .*\n/gm, ''); // it has times, which differ
  expect(withoutLog).toBe(`One airline is too slow, so it is left out
  held Fly Two
  held Hotel Lisbon
  the customer sees: Fly Two and Hotel Lisbon for 320
The hotel is full, so the flight is released
  held Fly Two
  released Fly Two
  the customer sees: Sorry, that trip is not available
The customer closes the page, so the flight is released
  held Fly Two
  the customer is gone
  released Fly Two
`);
});

it('is drawn with the code it has now', () => {
  const example = readFileSync('examples/hold-trip.ts', 'utf8');
  const picture = readFileSync('docs/pictures/hold-trip.svg', 'utf8');
  const lines = [...picture.matchAll(/monospace"[^>]*>([^<]+)</g)].map(([, line = '']) =>
    line.replace(/^\w+: /, '').replace('&gt;', '>'),
  );
  expect(lines).toHaveLength(6);
  for (const line of lines) expect(example).toContain(line);
});
