// Compares two versions of a code, to show what one has and the other doesn't: whole lines, or only some words of a line.

/**
 * Aligns two lists, so that the scores of the pairs add up to the most. `score(one, other)` is 0 for what doesn't belong together.
 * Gives the pairs and what is left alone, in order: `[place in before?, place in after?]`.
 */
function align(before, after, score) {
  const best = Array.from({ length: before.length + 1 }, () => Array(after.length + 1).fill(0)); // from here to the end
  for (let b = before.length - 1; b >= 0; b--) {
    for (let a = after.length - 1; a >= 0; a--) {
      const fit = score(before[b], after[a]);
      best[b][a] = Math.max(best[b + 1][a], best[b][a + 1], fit > 0 ? fit + best[b + 1][a + 1] : 0);
    }
  }
  const aligned = [];
  let [b, a] = [0, 0];
  while (b < before.length || a < after.length) {
    const fit = b < before.length && a < after.length ? score(before[b], after[a]) : 0;
    if (fit > 0 && best[b][a] === fit + best[b + 1][a + 1]) aligned.push([b++, a++]);
    else if (b < before.length && (a === after.length || best[b][a] === best[b + 1][a])) aligned.push([b++, undefined]);
    else aligned.push([undefined, a++]);
  }
  return aligned;
}

const wordsOf = (line) => line.match(/\w+|\s+|[^\w\s]/g) ?? [];
const weightOf = (word) => (/\w/.test(word) ? 3 : word.trim() ? 1 : 0.1); // brackets and commas say less than names
const alignWords = (before, after) => align(before, after, (one, other) => (one === other ? weightOf(one) : 0));

/** How alike two lines are, from 0 to 1. Less than a third is nothing. */
function likeness(before, after) {
  if (before === after) return before.trim() ? 1 : 0.1; // an empty line says little
  const [old, now] = [before, after].map(wordsOf);
  const sum = (words) => words.reduce((total, word) => total + weightOf(word), 0);
  const shared = alignWords(old, now).flatMap(([b, a]) => (b !== undefined && a !== undefined ? [old[b]] : []));
  const alike = (2 * sum(shared)) / (sum(old) + sum(now));
  return alike > 1 / 3 ? alike * 0.9 : 0;
}

/** Marks the letters of a line that `isNew` tells, by their place. `html` is the line with its colors. */
function markLetters(html, isNew) {
  let at = 0;
  let open = false;
  let marked = '';
  const turn = (on) => {
    if (on !== open) marked += on ? '<mark>' : '</mark>';
    open = on;
  };
  for (const [piece] of html.matchAll(/<[^>]+>|&[^;]+;|[^]/g)) {
    turn(piece.startsWith('<') ? false : isNew[at++]);
    marked += piece;
  }
  turn(false);
  return marked;
}

/** For each letter of `line`, whether it belongs to something that is missing in `other`. Brackets and commas alone don't count. */
function newLetters(line, other) {
  const words = wordsOf(line);
  const shared = new Set(
    alignWords(words, wordsOf(other))
      .filter(([, there]) => there !== undefined)
      .map(([here]) => here),
  );
  const pieces = []; // words in a row that are all new, or all shared
  words.forEach((word, index) => {
    const isNew = !shared.has(index);
    if (pieces.at(-1)?.isNew === isNew) pieces.at(-1).text += word;
    else pieces.push({ isNew, text: word });
  });
  return pieces.flatMap(({ isNew, text }) => Array(text.length).fill(isNew && /\w/.test(text)));
}

/**
 * The lines of two versions as one list. Each is in `both`, or only `old` or only `new`, with its place in its own version. A line
 * that was changed comes twice, with `partly`, and its new words are marked. `painted` has the same lines with their colors.
 */
export function mergeVersions(before, after, painted) {
  return align(before, after, likeness).flatMap(([b, a]) => {
    if (b === undefined) return [{ in: 'new', after: a, text: after[a], html: painted.after[a] }];
    if (a === undefined) return [{ in: 'old', before: b, text: before[b], html: painted.before[b] }];
    if (before[b] === after[a]) return [{ in: 'both', before: b, after: a, text: after[a], html: painted.after[a] }];
    return [
      {
        in: 'old',
        partly: true,
        before: b,
        text: before[b],
        html: markLetters(painted.before[b], newLetters(before[b], after[a])),
      },
      {
        in: 'new',
        partly: true,
        after: a,
        text: after[a],
        html: markLetters(painted.after[a], newLetters(after[a], before[b])),
      },
    ];
  });
}
