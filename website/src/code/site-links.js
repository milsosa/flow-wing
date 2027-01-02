// Where the links in the Markdown of the repository go on the site
import { basename, posix } from 'node:path';
import { GITHUB } from './addresses.js';
import { examples } from './examples.js';
import { guides } from './guides.js';
import { slug } from './slug.js';

const anchorsOf = ({ text }) => [...text.matchAll(/^#+ (.*)$/gm)].map(([, title]) => slug(title));

/** A guide can hold several texts, and the README fills several guides. So the heading says which guide it is. */
function inGuides(target, anchor, href) {
  const found = guides.filter(({ source }) => source === target);
  if (found.length === 0) return undefined;
  if (!anchor) return found[0].page;
  const guide = found.find((one) => anchorsOf(one).includes(anchor));
  if (!guide) throw new Error(`${target}: no heading for ${href}`);
  return `${guide.page}#${anchor}`;
}

function inExamples(target) {
  if (target === 'examples/README.md') return 'examples.html';
  const withFile = examples.find(({ files }) => files.some(({ path }) => path === target));
  if (withFile) return withFile.files.length === 1 ? withFile.page : `${withFile.page}#${slug(basename(target))}`;
  return examples.find(({ readme, script }) => target === readme || target === posix.dirname(script))?.page;
}

/** What isn't on a page is source code, and stays on GitHub. `from` is the path of the text with the link. */
export function linkTo(href, from) {
  if (/^https?:/.test(href) || /^[\w-]+\.html/.test(href)) return href;
  const [path, anchor] = href.split('#');
  if (!path && !guides.some(({ source }) => source === from)) return `#${anchor}`;
  const target = path ? posix.join(posix.dirname(from), path) : from;
  return inGuides(target, anchor, href) ?? inExamples(target) ?? `${GITHUB}/blob/main/${target}`;
}
