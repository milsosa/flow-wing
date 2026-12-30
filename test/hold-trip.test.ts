import { execFileSync } from 'node:child_process';
import { expect, it } from 'vitest';

it('holds a trip, or nothing', () => {
  const output = execFileSync(process.execPath, ['examples/hold-trip.ts'], { encoding: 'utf8', stdio: 'pipe' });
  expect(output).toBe(`One airline is too slow, so it is left out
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
