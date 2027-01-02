// The search in the navigation
import MiniSearch from 'minisearch';
import { escape } from './timeline.js';

const MOST = 12; // results
const dialog = document.querySelector('dialog.search');
const input = dialog.querySelector('input');
const list = dialog.querySelector('ul');
const status = dialog.querySelector('[role=status]');

let loading; // the index, from the first time the search is open
function load() {
  loading ??= import(/* @vite-ignore */ new URL('search-index.js', document.baseURI).href).then(
    ({ default: parts }) => {
      const index = new MiniSearch({
        idField: 'href',
        fields: ['title', 'page', 'text'],
        storeFields: ['title', 'page', 'text'],
        searchOptions: {
          boost: { title: 4, page: 2 },
          prefix: true,
          fuzzy: (word) => (word.length > 4 ? 0.2 : false),
          combineWith: 'AND',
        },
      });
      index.addAll(parts);
      return index;
    },
  );
  return loading;
}

/** The text with the words that were found marked. */
function marked(text, words) {
  const any = new RegExp(
    `(${words.map((word) => RegExp.escape?.(word) ?? word.replace(/[^\p{L}\p{N}]/gu, '\\$&')).join('|')})`,
    'giu',
  );
  return text
    .split(any)
    .map((part, at) => (at % 2 ? `<mark>${escape(part)}</mark>` : escape(part)))
    .join('');
}
/** The part of a text around the first word that was found. */
function around(text, words) {
  const first = Math.min(...words.map((word) => text.toLowerCase().indexOf(word)).filter((at) => at >= 0), text.length);
  const from = first === text.length || first < 30 ? 0 : text.indexOf(' ', first - 30) + 1;
  return `${from ? '… ' : ''}${text.slice(from, from + 140)}`;
}
const resultOf = ({ id, title, page, text, terms }) =>
  `<li><a href="${escape(id)}"><span>${marked(title, terms)}${title === page ? '' : ` <span class="where">${escape(page)}</span>`}</span><span class="around">${marked(around(text, terms), terms)}</span></a></li>`;

async function search() {
  const wanted = input.value.trim();
  const index = await load().catch(() => undefined);
  if (wanted !== input.value.trim()) return; // typed on meanwhile
  const results = wanted && index ? index.search(wanted).slice(0, MOST) : [];
  list.innerHTML = results.map(resultOf).join('');
  status.classList.toggle('hidden', results.length > 0); // everybody else sees how many there are
  status.textContent = !index
    ? 'The search could not be loaded.'
    : !wanted
      ? ''
      : results.length === 0
        ? `Nothing found for “${wanted}”`
        : `${results.length} ${results.length === 1 ? 'result' : 'results'}`;
}

function open() {
  if (dialog.open || dialog.closest('[inert]')) return; // something else fills the page
  dialog.showModal();
  input.select();
  load().catch(() => {}); // `search` says so
}

document.querySelector('.search-open').addEventListener('click', open);
input.addEventListener('input', search);
addEventListener('keydown', (event) => {
  if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey)) return;
  event.preventDefault();
  open();
});
// Up and down go through the results, and Enter in the field opens the first one
dialog.addEventListener('keydown', (event) => {
  const links = [input, ...list.querySelectorAll('a')];
  const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
  if (step) {
    event.preventDefault();
    links[Math.min(Math.max(links.indexOf(document.activeElement) + step, 0), links.length - 1)].focus();
  } else if (event.key === 'Enter' && document.activeElement === input) links[1]?.click();
});
// A result on this page only moves it, and a click beside the dialog closes it
dialog.addEventListener('click', ({ target }) => (target === dialog || target.closest('a')) && dialog.close());
