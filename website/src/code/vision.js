// The vision, as the README of the repository says it, so that the home page can't say something else
import { partsOfReadme } from './guides.js';

const text = partsOfReadme('The vision').replaceAll("'", '’');
const [, why] = text.split('\n\n');

/** What the README says after one of its bold headings. */
function pointOf(heading) {
  const point = text.match(new RegExp(`^- \\*\\*${heading}\\.\\*\\* (.*?)(?=\\n- |\\n\\n)`, 'ms'));
  if (!point) throw new Error(`"The vision" in README.md has no point "${heading}"`);
  return { heading, text: point[1].replace(/\s+/g, ' ') };
}

export { why };
export const happyPath = pointOf('You write the happy path');
export const abstractions = pointOf('Good abstractions compose');
