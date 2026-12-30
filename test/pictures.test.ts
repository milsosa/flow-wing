import { expect, it } from 'vitest';
import { motion } from '../scripts/pictures/motion.ts';

// The pictures in the README have to show what the code does now. After a change on purpose, run: npm run pictures
it.each(Object.entries(motion))('docs/motion/%s.svg matches the code', async (name, draw) => {
  await expect(await draw()).toMatchFileSnapshot(`../docs/motion/${name}.svg`);
});
