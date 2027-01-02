import { linesOfCalls, linksOf } from './links.js';
import { paint } from './paint.js';
import { mergeVersions } from './versions.js';

/** The main file of a demo that also has a `plain` version. Both are in one list of lines, and style sheets show one of them, or both. */
export function twoVersions(plain, main, files, places) {
  const linksOfPlain = linksOf({ ...main, code: plain }, files);
  const [before, after] = [plain, main.code].map((code) => code.split('\n'));
  const painted = {
    before: paint(plain, 'ts', linksOfPlain).split('\n'),
    after: paint(main.code, 'ts', linksOf(main, files)).split('\n'),
  };
  const merged = mergeVersions(before, after, painted);
  const move =
    (version) =>
    ([from, [first, last]]) => [from, [first, last].map((line) => merged.findIndex((one) => one[version] === line))];
  return {
    places: Object.fromEntries(Object.entries(places).map(move('after'))),
    plainPlaces: Object.fromEntries(Object.entries(linesOfCalls(plain, [...linksOfPlain.keys()])).map(move('before'))),
    code: merged
      .map(({ in: where, partly, text, html }) => {
        const kind = `${where}${partly || !text.trim() ? '' : ' whole'}`;
        // A long line goes on below, two letters further in than it starts
        return `<span class="line ${kind}" style="--in:${text.search(/\S|$/) + 2}ch"><span>${html || ' '}</span></span>`;
      })
      .join(''),
  };
}
