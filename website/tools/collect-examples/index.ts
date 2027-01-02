// Collects everything about the example scripts into one file of data. It knows nothing about the pages that show it.
// node collect-examples/index.ts <repository> <file for the data>
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ExampleError, findExamples } from './find.ts';
import type { Example } from './find.ts';
import { readFlows } from './read-flows.ts';
import { recordCases } from './record.ts';

/** An example with its flows and recorded cases. `shown` is the path of the file that has its flows. */
async function collect(repository: string, example: Example) {
  const { script, files } = example;
  const cases = await recordCases(repository, script);
  const readings = files.map(({ path }) => ({ shown: path, ...readFlows(repository, path) }));
  const reading = readings.find(({ flows }) => cases.every((one) => flows.some(({ name }) => name === one.flow)));
  if (!reading)
    throw new ExampleError(
      script,
      `no file has all the flows that its cases run: ${[...new Set(cases.map(({ flow }) => flow))].join(', ')}.`,
    );
  return { ...example, ...reading, cases, printed: run(repository, script) };
}
export type CollectedExample = Awaited<ReturnType<typeof collect>>;

/** What the script prints when somebody runs it. */
function run(repository: string, script: string) {
  try {
    return execFileSync('sh', ['-c', '"$0" "$1" 2>&1', process.execPath, script], {
      cwd: repository,
      encoding: 'utf8',
      timeout: 60_000,
    });
  } catch (error) {
    throw new ExampleError(script, `\`node ${script}\` failed.\n${(error as { stdout: string }).stdout}`);
  }
}

const [repository, target] = process.argv.slice(2).map((path) => resolve(path)) as [string, string];
try {
  const examples = [];
  for (const example of findExamples(repository)) examples.push(await collect(repository, example));
  writeFileSync(target, JSON.stringify(examples, null, 1));
  console.log(`${examples.length} examples, ${examples.flatMap(({ cases }) => cases).length} cases`);
} catch (error) {
  if (!(error instanceof ExampleError)) throw error;
  console.error(`An example can't be shown.\n\n  ${error.message}\n`);
  process.exitCode = 1;
}
