// Measures how much time flow-wing adds to a step: npm run bench
// With the folder of another version, it compares the two, and fails if a case became much slower:
// npm run bench -- ../flow-wing-before
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Bench } from 'tinybench';
import * as currentVersion from '../src/index.ts';
import { casesOf } from './cases.ts';
import type { Case } from './cases.ts';

const rounds = 11;
/** Smaller differences can come from the computer. */
const muchSlower = { times: 1.5, microseconds: 0.5 };

const [folder] = process.argv.slice(2);
const loadVersion = async (path: string): Promise<typeof currentVersion> =>
  import(pathToFileURL(resolve(path, 'src/index.ts')).href);
const previousCases = folder ? casesOf(await loadVersion(folder)) : undefined;

/** The time of one step in microseconds, for each version. */
async function measure(versions: readonly Case[]) {
  const bench = new Bench({ time: 30, iterations: 2, warmupTime: 20, warmupIterations: 2, throws: true });
  // The versions take turns, so that a slow moment of the computer counts for both.
  for (let round = 0; round < rounds; round++) {
    for (const [i, { call }] of versions.entries()) bench.add(`version ${i}, round ${round}`, call);
  }
  const medians = (await bench.run()).map(({ result }) => ('latency' in result ? result.latency.p50 : NaN));
  return versions.map(({ steps }, i) => {
    const ownMedians = medians.filter((_, task) => task % versions.length === i).sort((a, b) => a - b);
    return (ownMedians[(rounds - 1) / 2]! * 1000) / steps;
  });
}

for (const [name, current] of Object.entries(casesOf(currentVersion))) {
  const previous = previousCases?.[name];
  const times = await measure(previous ? [previous, current] : [current]);
  const [previousTime, currentTime] = [times[0]!, times.at(-1)!];
  const ratio = currentTime / previousTime;
  const tooSlow = ratio > muchSlower.times && currentTime - previousTime > muchSlower.microseconds;
  if (tooSlow) process.exitCode = 1;
  console.log(
    name.padEnd(48),
    ...times.map((time) => `${time.toFixed(1).padStart(6)} µs`),
    previous ? `x ${ratio.toFixed(2)}${tooSlow ? '  much slower' : ''}` : '',
  );
}
