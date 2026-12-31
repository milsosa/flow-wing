import { expect, it } from 'vitest';
import { pictures } from '../scripts/pictures/pictures.ts';

// The pictures have to show what the code does now. After a change on purpose, run: npm run pictures
it.each(Object.entries(pictures))('docs/%s.svg matches the code', async (name, draw) => {
  await expect(await draw()).toMatchFileSnapshot(`../docs/${name}.svg`);
});
