import { globSync, readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { fill, guides } from '../scripts/samples.ts';

// The guides have to show the samples as they are now. After a change in docs/samples, run: pnpm samples
it.each(guides)('%s shows the samples in docs/samples', async (guide) => {
  await expect(fill(guide)).toMatchFileSnapshot(`../../${guide}`);
});

it('keeps every TypeScript sample in a file, and shows each of them', () => {
  const text = guides.map((guide) => readFileSync(guide, 'utf8')).join('\n');
  const named = [...text.matchAll(/<!-- (docs\/samples\/\S+) -->\n\n```/g)].map(([, path]) => path);
  expect(text.match(/^```ts$/gm)).toHaveLength(named.filter((path) => path?.endsWith('.ts')).length);
  // These stand for a module that Cloudflare has, and for the code of a shop
  const files = globSync('docs/samples/*/*.*').filter(
    (path) => !/(cloudflare-workers|from-plain-code\/services).ts$/.test(path),
  );
  expect(named.sort()).toEqual(files.sort());
});
