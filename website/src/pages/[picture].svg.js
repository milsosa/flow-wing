// The pictures of the guides, each also with the colors of a dark page: at-once.svg and at-once-dark.svg
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { repository } from '../../repository.js';
import { recolor } from '../browser/player.js';

const folder = join(repository, 'docs/pictures');

/** A failed step ends in a bar here, and in a cross in the repository, until its pictures are drawn again. */
const withBars = (svg) =>
  svg.replace(
    /M([\d.]+) ([\d.]+)l(\d+) \3m0 -\3l-\3 \3/g,
    (_, x, y, size) => `M${Number(x) + size / 2} ${Number(y) - 1}v${Number(size) + 2}`,
  );

export const getStaticPaths = () =>
  readdirSync(folder)
    .filter((file) => file.endsWith('.svg'))
    .flatMap((file) => {
      const name = file.replace('.svg', '');
      const svg = withBars(readFileSync(join(folder, file), 'utf8'));
      return [
        { params: { picture: name }, props: { svg } },
        { params: { picture: `${name}-dark` }, props: { svg: recolor(svg, (light, dark) => dark ?? light) } },
      ];
    });

export const GET = ({ props }) => new Response(props.svg, { headers: { 'content-type': 'image/svg+xml' } });
