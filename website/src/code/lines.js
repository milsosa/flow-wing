import ts from 'typescript';
import { namesIn } from '../../tools/collect-examples/read-flows.ts';
import { escape } from '../browser/timeline.js';
import { paint } from './paint.js';

const SHORTEST_FOLD = 4; // lines. Folding less than this hides more than it saves
/** The lines of code as the page shows them. What isn't one of the `parts` is folded: a line says what is there, and opens it. */
export function codeLines(shown, parts, links) {
  const lines = paint(shown, 'ts', links)
    .split('\n')
    .map((line) => `<span class="line">${line || ' '}</span>`);
  if (!parts) return lines.join('');
  const source = ts.createSourceFile('shown.ts', shown, ts.ScriptTarget.Latest, true);
  const lineOf = (at) => source.getLineAndCharacterOfPosition(at).line;
  const groups = []; // neighbours that are both folded, or both not
  for (const statement of source.statements) {
    const names = namesIn(statement);
    const folded = !names.some((name) => parts.includes(name));
    const label = ts.isImportDeclaration(statement)
      ? 'imports'
      : names
          .join(', ')
          .replace(/[{}]\s?/g, '')
          .trim() || 'running it';
    const from = lineOf(ts.getLeadingCommentRanges(shown, statement.pos)?.[0].pos ?? statement.getStart()); // with the comment above it
    const last = groups.at(-1);
    if (last?.folded === folded) last.labels.add(label);
    else groups.push({ folded, from, labels: new Set([label]) });
  }
  return groups
    .map(({ folded, from, labels }, index) => {
      const own = lines.slice(index ? from : 0, groups[index + 1]?.from);
      if (!folded || own.length < SHORTEST_FOLD) return own.join('');
      return `<details class="fold"><summary>${escape([...labels].join(', '))}</summary>${own.join('')}</details>`;
    })
    .join('');
}
