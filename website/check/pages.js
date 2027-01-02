// Opens every page of dist/ in Chrome, as a phone in dark mode and as a computer in light mode. It fails if a page has an error, loads
// something from outside, is wider than the screen, has a link that leads nowhere, or has an accessibility problem that axe finds.
// pnpm check, after pnpm build. Uses the Chrome that is installed, or the one at CHROME
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { chromium } from 'playwright-core';
import { slug } from '../src/code/slug.js';

const SITE = 'https://localhost/a-folder/'; // the site has to work in any folder
const SIZES = {
  phone: { viewport: { width: 390, height: 844 }, colorScheme: 'dark' },
  computer: { viewport: { width: 1280, height: 900 }, colorScheme: 'light' },
};
const dist = join(import.meta.dirname, '../dist');
const axe = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
const pages = readdirSync(dist).filter((name) => name.endsWith('.html'));

const problems = [];
const anchors = new Map(); // of each page
const links = []; // from one page to another, checked at the end

/** Gives the browser the files of dist/, and nothing else. */
async function serve(route, tell) {
  const url = route.request().url();
  const file = join(dist, new URL(url).pathname.replace(new URL(SITE).pathname, ''));
  if (url.startsWith(SITE) && existsSync(file)) return route.fulfill({ path: file });
  tell(`asks for ${url}`);
  return route.abort();
}

/** Runs in the page. */
async function look() {
  const { violations } = await window.axe.run();
  return {
    ids: [...document.querySelectorAll('[id]')].map(({ id }) => id),
    files: [...document.querySelectorAll('[data-file]')].map(({ dataset }) => dataset.file),
    cases: [...document.querySelectorAll('[data-case]')].map(({ textContent }) => textContent),
    links: [...document.querySelectorAll('a[href]')].map(({ href }) => href),
    tooWide: document.documentElement.scrollWidth - innerWidth,
    violations: violations.map(({ id, nodes }) => `${id}: ${nodes[0].target}`),
  };
}

async function check(context, name, size) {
  const tell = (problem) => problems.push(`${name} (${size}) ${problem}`);
  const page = await context.newPage();
  page.on('pageerror', ({ message }) => tell(`has an error: ${message}`));
  await page.route('**', (route) => serve(route, tell));
  await page.goto(SITE + name);
  await page.evaluate(axe);
  const seen = await page.evaluate(look);
  if (seen.tooWide > 0) tell(`is ${seen.tooWide} px wider than the screen`);
  seen.violations.forEach(tell);
  anchors.set(name, [...seen.ids, ...seen.files, ...seen.cases.map(slug)]); // an address can choose a file or a case of a demo
  links.push(...seen.links.filter((href) => href.startsWith(SITE)).map((href) => ({ href, tell })));
  await page.close();
}

const browser = await chromium.launch(
  process.env.CHROME ? { executablePath: process.env.CHROME } : { channel: 'chrome' },
);
for (const [size, options] of Object.entries(SIZES)) {
  const context = await browser.newContext(options);
  for (const name of pages) await check(context, name, size);
  await context.close();
}
await browser.close();

for (const { href, tell } of links) {
  const [name, anchor] = href.slice(SITE.length).split('#');
  if (!anchors.has(name)) tell(`links to ${name}, which doesn't exist`);
  else if (anchor && !anchors.get(name).includes(decodeURIComponent(anchor)))
    tell(`links to ${name}#${anchor}, which doesn't exist`);
}

for (const problem of new Set(problems)) console.error(problem);
console.log(`${pages.length} pages, ${problems.length} problems`);
process.exitCode = problems.length > 0 ? 1 : 0;
