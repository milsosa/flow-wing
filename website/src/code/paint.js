// Colors code while the site is built
import { createHighlighter } from 'shiki';

const escapeHtml = (text) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// Code is coloured here, so the pages need no highlighter. site.css has a colour for each of these kinds.
const KINDS = {
  word: [
    'keyword',
    'storage',
    'punctuation.definition.template-expression',
    'constant.language.boolean',
    'constant.language.null',
    'constant.language.undefined',
    'variable.language',
  ],
  text: ['string', 'punctuation.definition.string', 'constant.character.escape'],
  call: ['entity.name.function', 'support.function'],
  type: ['entity.name.type', 'support.type', 'support.class', 'entity.other.inherited-class', 'constant.numeric'],
  note: ['comment', 'punctuation.definition.comment'],
  plain: [
    'keyword.operator',
    'meta.template.expression',
    'punctuation',
    'variable.other',
    'variable.parameter',
    'meta.object-literal.key',
  ],
};
const color = (kind) => `#${String(Object.keys(KINDS).indexOf(kind) + 1).padStart(6, '0')}`;
const kindOf = Object.fromEntries(Object.keys(KINDS).map((kind) => [color(kind), kind]));
const highlighter = await createHighlighter({
  langs: ['ts', 'bash'],
  themes: [
    {
      name: 'site',
      type: 'light',
      fg: color('plain'),
      bg: '#ffffff',
      settings: [
        ...['plain', 'word', 'text', 'call', 'type', 'note'].map((kind) => ({
          scope: KINDS[kind],
          settings: { foreground: color(kind) },
        })),
        {
          scope: ['storage.type.function.arrow', 'keyword.operator.new', 'keyword.operator.expression'],
          settings: { foreground: color('word') },
        },
      ],
    },
  ],
});
/** Names from another file of the demo lead to where they are defined. `links` has the file and the line of each name. */
const linked = (code, links) =>
  escapeHtml(code).replace(/[\w$]+/g, (word) => {
    const to = links.get(word);
    return to ? `<a href="#${to.file}" data-line="${to.line}">${word}</a>` : word;
  });
/** Each line on its own: no tag goes over a line break, so that a page can work with single lines. */
export const paint = (code, lang, links) =>
  highlighter
    .codeToTokensBase(code, { lang, theme: 'site' })
    .map((line) =>
      line
        .map(({ content, color: of }) => {
          const kind = kindOf[of?.toLowerCase()] ?? 'plain';
          const text = links && !['note', 'text'].includes(kind) ? linked(content, links) : escapeHtml(content);
          return kind === 'plain' || !content.trim() ? text : `<span class="c-${kind}">${text}</span>`;
        })
        .join(''),
    )
    .join('\n');
