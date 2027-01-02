// Turns the Markdown of the repository into parts of a page
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { Info, Lightbulb, TriangleAlert } from 'lucide-static';
import markdownIt from 'markdown-it';
import { repository } from '../../repository.js';
import { escape, logLine } from '../browser/timeline.js';
import { fit } from './fit.js';
import { linkTo } from './site-links.js';
import { paint } from './paint.js';
import { slug } from './slug.js';

const md = markdownIt({ html: false });

const terminal = (lines) =>
  `<div class="terminal" data-full="the log"><pre class="log" tabindex="0">${lines}</pre></div>\n`;
md.renderer.rules.fence = (tokens, index) => {
  const { content, info } = tokens[index];
  const text = content.trimEnd();
  if (info.startsWith('terminal '))
    return terminal(
      `<span class="command">$ ${escape(info.slice(9))}</span>\n${text.split('\n').map(logLine).join('\n')}`,
    );
  // ```ts limit.ts: the name of the file is shown above its code
  const [given = '', name] = info.trim().split(' ');
  const lang = { js: 'ts', javascript: 'ts', typescript: 'ts', sh: 'bash' }[given] ?? given;
  if (!lang && /^(ok|failed) /.test(text)) return terminal(text.split('\n').map(logLine).join('\n'));
  return `<div class="code" data-full="the code">${name ? `<div class="file"><span>${escape(name)}</span><button type="button" class="copy" aria-label="Copy ${escape(name)}">Copy</button></div>` : ''}<pre tabindex="0"><code>${['ts', 'bash'].includes(lang) ? paint(text, lang) : escape(text)}</code></pre></div>
`;
};
// A callout is a quote that starts with its kind, as on GitHub: `> [!WARNING]`
const callouts = {
  WARNING: { title: 'Warning', icon: TriangleAlert }, // ignoring it can do harm
  NOTE: { title: 'Note', icon: Info }, // a limit to know before choosing something
  TIP: { title: 'Tip', icon: Lightbulb }, // a better way that is easy to miss
};
md.core.ruler.before('inline', 'callouts', ({ tokens }) => {
  for (const [at, quote] of tokens.entries()) {
    const text = tokens[at + 2];
    const [start, kind] = (quote.type === 'blockquote_open' && text.content.match(/^\[!(\w+)\]\n/)) || [];
    if (!kind) continue;
    if (!callouts[kind]) throw new Error(`There is no callout of the kind ${kind}`);
    quote.meta = callouts[kind];
    text.content = text.content.slice(start.length);
  }
});
md.renderer.rules.blockquote_open = (tokens, index) => {
  const callout = tokens[index].meta;
  if (!callout) return '<blockquote>';
  const { title, icon } = callout;
  return `<blockquote class="callout" data-kind="${title}"><p class="kind">${icon}${title}</p>`;
};
md.renderer.rules.heading_open = (tokens, index, _, env) => {
  const title = tokens[index + 1].children.map(({ content }) => content).join('');
  const { tag } = tokens[index];
  env.headings.push({ tag, title, id: slug(title) });
  return `<${tag} id="${slug(title)}">`;
};
md.renderer.rules.link_open = (tokens, index, _, env) =>
  `<a href="${escape(linkTo(tokens[index].attrGet('href'), env.source))}">`;
md.renderer.rules.image = (tokens, index) => {
  const file = basename(tokens[index].attrGet('src'));
  return `<span class="film" data-full="the picture"><span class="pic scroll" tabindex="0"><picture><source srcset="${file.replace('.svg', '-dark.svg')}" media="(prefers-color-scheme: dark)"><img src="${file}" alt="${escape(tokens[index].content)}"></picture></span>${readFileSync(join(repository, 'docs/pictures', file), 'utf8').includes('@keyframes') ? '<span class="player"></span>' : ''}</span>`;
};
// On a phone each row of a table becomes a small list, which needs the name of the column
md.renderer.rules.table_open = (tokens, index, _, env) => {
  env.columns = [];
  for (let at = index; tokens[at].type !== 'thead_close'; at++)
    if (tokens[at].type === 'th_open') env.columns.push(tokens[at + 1].content);
  return `<table class="${env.columns.some(Boolean) ? '' : 'plain'}">`;
};
md.renderer.rules.tr_open = (_, __, ___, env) => ((env.column = 0), '<tr>');
md.renderer.rules.td_open = (_, __, ___, env) => `<td data-l="${escape(env.columns[env.column++])}">`;

/**
 * The text as HTML, and its headings. `source` is the path of the text in the repository, where its links start. Its code is made as
 * narrow as the page.
 */
export async function renderPage(text, source) {
  const parts = text.split(/(```ts[^\n]*\n.*?```)/s);
  for (const [at, part] of parts.entries()) {
    const [, open, code] = part.match(/^(```ts[^\n]*\n)(.*?)```$/s) ?? [];
    if (code) parts[at] = `${open}${await fit(code)}\`\`\``;
  }
  const env = { source, headings: [] };
  return { html: md.render(parts.join(''), env), headings: env.headings };
}

export const render = async (text, source) => (await renderPage(text, source)).html;
