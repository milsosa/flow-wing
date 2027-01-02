// Makes the code of a page as narrow as the page, so that nobody has to scroll sideways to read it.
// The repository has lines of up to 120 characters. Only the layout changes here, and where comments stand.
import { format } from 'prettier';

const WIDTH = 82;

/** Breaks a comment into lines. `start` stands before each of them. */
function wrap(text, width, start, more = '') {
  const lines = [''];
  for (const word of text.trim().split(/\s+/)) {
    const line = lines.at(-1);
    const own = lines.length === 1 ? '' : more;
    if (line && start.length + own.length + line.length + 1 + word.length > width) lines.push(word);
    else lines[lines.length - 1] = line ? `${line} ${word}` : word;
  }
  return lines.map((line, index) => `${start}${index ? more : ''}${line}`);
}

/** Wraps the comments that are too wide. Lines of one comment that belong together are filled again. */
function wrapComments(lines, width) {
  const out = [];
  for (let at = 0; at < lines.length; at++) {
    const single = lines[at].length > width && lines[at].match(/^(\s*)\/\*\* (.*) \*\/$/);
    if (single) {
      out.push(`${single[1]}/**`, ...wrap(single[2], width, `${single[1]} * `), `${single[1]} */`);
      continue;
    }
    const start = lines[at].match(/^\s*(?:\/\/|\*) (?=\S)/)?.[0];
    if (!start) {
      out.push(lines[at]);
      continue;
    }
    const block = [lines[at]];
    while (lines[at + 1]?.startsWith(start) && !/^(\d+\.|-|@|\s)/.test(lines[at + 1].slice(start.length)))
      block.push(lines[++at]);
    const list = block[0].slice(start.length).match(/^(\d+\.|-) /)?.[0].length ?? 0;
    if (block.every((line) => line.length <= width)) out.push(...block);
    else out.push(...wrap(block.map((line) => line.slice(start.length)).join(' '), width, start, ' '.repeat(list)));
  }
  return out;
}

/** A comment after code that doesn't fit moves above it. */
function liftComment(line, width) {
  const [, indent, before, comment] = (line.length > width && line.match(/^(\s*)([^\s/)\]}].*?) \/\/ (.*)$/)) || [];
  return comment ? [...wrap(comment, width, `${indent}// `), `${indent}${before}`] : [line];
}

export async function fit(code, width = WIDTH) {
  const lift = (line) => liftComment(line, width);
  if (code.split('\n').every((line) => line.length <= width)) return code;
  const formatted = await format(code.split('\n').flatMap(lift).join('\n'), {
    parser: 'typescript',
    printWidth: width,
    singleQuote: true,
    trailingComma: 'all',
  });
  const lines = formatted.trimEnd().split('\n').flatMap(lift);
  return `${wrapComments(lines, width).join('\n')}\n`;
}
