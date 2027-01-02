// Measures how much time and memory flow-wing adds to a step: pnpm bench
// With the folder of another version, it compares the two, and fails if a case became much slower:
// pnpm bench ../flow-wing-before
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { Bench } from 'tinybench';
import * as currentVersion from '../src/index.ts';
import { casesOf, memoryCasesOf, waitingSteps } from './cases.ts';
import type { Case } from './cases.ts';

const rounds = 11;
/** Smaller differences can come from the computer. */
const muchSlower = { times: 1.5, microseconds: 0.5 };

/** Memory differs by less than 1% from one time to the next. */
const muchMoreMemory = 1.2;

const [folder] = process.argv.slice(2);
const loadVersion = async (path: string): Promise<typeof currentVersion> =>
  import(pathToFileURL(resolve(path, 'src/index.ts')).href);
const previousVersion = folder ? await loadVersion(folder) : undefined;
const previousCases = previousVersion && casesOf(previousVersion);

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

setFlagsFromString('--expose-gc');
const collectGarbage = runInNewContext('gc') as () => void;
const usedMemory = () => {
  collectGarbage();
  return process.memoryUsage().heapUsed;
};

/** The memory that one waiting step holds on to, in kilobytes. The first time, it includes code that was only just loaded. */
async function measureMemory(start: (release: Promise<void>) => Promise<unknown>) {
  let held = 0;
  for (let round = 0; round < 3; round++) {
    const { promise: release, resolve: end } = Promise.withResolvers<void>();
    const before = usedMemory();
    const ended = start(release);
    await new Promise((resolve) => setTimeout(resolve, 20));
    held = (usedMemory() - before) / waitingSteps / 1000;
    end();
    await ended;
  }
  return held;
}

/** Prints the last version, next to the one before if there is one. Fails if it got much worse. */
function report(name: string, unit: string, values: readonly number[], isMuchWorse: boolean) {
  const [previous, current] = [values[0]!, values.at(-1)!];
  if (isMuchWorse) process.exitCode = 1;
  console.log(
    name.padEnd(48),
    ...values.map((value) => `${value.toFixed(1).padStart(6)} ${unit}`),
    values.length > 1 ? `x ${(current / previous).toFixed(2)}${isMuchWorse ? '  much worse' : ''}` : '',
  );
}

for (const [name, current] of Object.entries(casesOf(currentVersion))) {
  const previous = previousCases?.[name];
  const times = await measure(previous ? [previous, current] : [current]);
  const [previousTime, currentTime] = [times[0]!, times.at(-1)!];
  const isMuchSlower =
    currentTime / previousTime > muchSlower.times && currentTime - previousTime > muchSlower.microseconds;
  report(name, 'µs', times, isMuchSlower);
}

console.log('\nMemory of a step while it waits');
const previousMemoryCases: Partial<ReturnType<typeof memoryCasesOf>> = previousVersion
  ? memoryCasesOf(previousVersion)
  : {};
for (const [name, current] of Object.entries(memoryCasesOf(currentVersion))) {
  const previous = previousMemoryCases[name as keyof typeof previousMemoryCases];
  const sizes = previous
    ? [await measureMemory(previous), await measureMemory(current)]
    : [await measureMemory(current)];
  report(name, 'kB', sizes, sizes.at(-1)! / sizes[0]! > muchMoreMemory);
}
