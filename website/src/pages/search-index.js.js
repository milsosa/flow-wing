// What the search finds: each part of a guide, and each example. src/browser/search.js loads it when somebody searches
import { examples } from '../code/examples.js';
import { guides } from '../code/guides.js';
import { renderPage } from '../code/markdown.js';

const ENTITIES = { '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&amp;': '&' };
const plain = (html) =>
  html
    .replace(/<[^>]+>|\[\[demo \S+\]\]/g, ' ')
    .replace(/&(lt|gt|quot|#39|amp);/g, (entity) => ENTITIES[entity])
    .replace(/\s+/g, ' ')
    .trim();

async function partsOf({ page, name, text, source }) {
  const { html, headings } = await renderPage(text, source);
  return html
    .split(/(?=<h[1-3] id=)/)
    .filter((part) => part.trim())
    .map((part, index) => {
      const { tag, title, id } = headings.filter(({ tag }) => ['h1', 'h2', 'h3'].includes(tag))[index];
      return {
        href: tag === 'h1' ? page : `${page}#${id}`,
        page: name,
        title,
        text: plain(part.replace(/^<h\d.*?<\/h\d>/s, '')),
      };
    });
}

export async function GET() {
  const parts = [
    ...(await Promise.all(guides.map(partsOf))).flat(),
    ...examples.map(({ page, title, about, caseTitles }) => ({
      href: page,
      page: 'Examples',
      title,
      text: `${about} ${caseTitles.join('. ')}`,
    })),
    {
      href: 'photo-upload.html',
      page: 'Examples',
      title: 'Accept a photo',
      text: 'One HTTP endpoint scans a photo, stores the file and saves a record.',
    },
  ];
  return new Response(`export default ${JSON.stringify(parts)};\n`, { headers: { 'content-type': 'text/javascript' } });
}
