// Takes the samples out of plugins.md and own-store.md, and the hook for prom-client out of the repository's hooks.md, type checks them
// against the library, and runs the tests beside this file. pnpm check:recipes
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const here = import.meta.dirname;
const website = resolve(here, '../..');
const repository = resolve(website, '..');
const out = join(here, 'out');
rmSync(out, { recursive: true, force: true });
mkdirSync(out);

const text = ['plugins.md', 'own-store.md'].map((name) => readFileSync(join(here, '..', name), 'utf8')).join('\n');
const [, measure] = readFileSync(join(repository, 'docs/hooks.md'), 'utf8').match(
  /<!-- docs\/samples\/hooks\/measure.ts -->\n\n```ts\n(.*?)```/s,
);
const imports = `import { Histogram } from 'prom-client';\nimport type { Hook } from '@flow-wing/core';\n\n`;
writeFileSync(join(out, 'measure.ts'), imports + measure.replace('const measure', 'export const measure'));

// A sample with a name is a file, and the others use those files
const uses = [];
for (const [, name, code] of text.matchAll(/```ts ?([\w.]*)\n(.*?)```/gs)) {
  if (name) writeFileSync(join(out, name), code);
  else uses.push(code);
}
const before = (name) => readFileSync(join(here, name), 'utf8');
const all = uses.map((code) => `{\n${code}}\n`).join('');
writeFileSync(join(out, 'uses.ts'), `${before('before-uses.ts')}export async function samples() {\n${all}}\n`);
// The sample at the top of the page, as it is printed, in a function that gives back what to test
writeFileSync(
  join(out, 'together.ts'),
  before('before-together.ts').replace('// the sample', () => uses[0]),
);
for (const file of ['plugins.test.ts', 'killed.ts']) copyFileSync(join(here, file), join(out, file));

const compilerOptions = {
  lib: ['ES2024', 'ESNext.Disposable', 'DOM'],
  typeRoots: [join(website, 'node_modules/@types')],
  paths: { '@flow-wing/core': [join(repository, 'packages/core/src/index.ts')] },
};
writeFileSync(
  join(out, 'tsconfig.json'),
  JSON.stringify({ extends: '../../../../tsconfig.json', compilerOptions, include: ['.'] }),
);
execFileSync(join(website, 'node_modules/.bin/tsc'), ['-p', out], { stdio: 'inherit' });
console.log('types are right');
execFileSync('node', ['--test', '--no-warnings', join(out, 'plugins.test.ts')], { stdio: 'inherit' });
