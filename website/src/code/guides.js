// The guides: their order, and their texts. Most come from docs/ and the README of the repository, so nothing is written twice
import { readFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { repository } from '../../repository.js';

/** The texts that only the website has, by the name of their file. */
const ownTexts = Object.fromEntries(
  Object.entries(import.meta.glob('../../guides/*.md', { query: '?raw', import: 'default', eager: true })).map(
    ([path, text]) => [basename(path), text],
  ),
);
function own(name) {
  if (!(name in ownTexts)) throw new Error(`guides/ has no ${name}`);
  return ownTexts[name];
}

const read = (path) => readFileSync(join(repository, path), 'utf8');

/** The repository says where the website shows something else, or more: `<!-- website: crash.md -->for GitHub<!-- /website -->`. */
const forWebsite = (text) =>
  text
    .replace(
      /<!-- website: (\S+) -->(.*?)<!-- \/website -->(\s?)/gs,
      (_, name, onGitHub, space) => own(name).trim() + (space || ' '),
    )
    .replace(/<!-- docs\/samples\/\S+ -->\n\n/g, ''); // where a sample comes from

const guideOf = (path) => forWebsite(read(path));

/** The README holds several pages. This takes the parts under these headings. */
export function partsOfReadme(...names) {
  const parts = guideOf('README.md').split(/^## /m).slice(1);
  return names
    .map((name) => {
      const part = parts.find((one) => one.startsWith(`${name}\n`));
      if (!part) throw new Error(`README.md has no part "${name}"`);
      return `## ${part}`;
    })
    .join('\n');
}

function start() {
  const { name, engines } = JSON.parse(read('packages/core/package.json'));
  const install = `\`\`\`bash\nnpm install ${name}\n\`\`\`\n\nNeeds Node ${engines.node.replace('>=', '')} or later.`;
  return `# Get started\n\n${install}\n\n${partsOfReadme('Try it', 'In practice', 'The whole API')}`;
}

/** The name in the menu, the page, where its links start, and its text. */
const guide = (group, path, name, source, text = guideOf(source)) => ({
  group,
  path,
  page: `${path}.html`,
  name,
  source,
  text,
});

export const guides = [
  guide('Start here', 'why', 'Why flow-wing', 'docs/why.md'),
  guide('Start here', 'start', 'Get started', 'README.md', start()),
  guide('Start here', 'from-plain-code', 'From plain code to a flow', 'docs/from-plain-code.md'),
  guide('Start here', 'compare', 'Where it fits', 'README.md', partsOfReadme('Where it fits').replace(/^##/gm, '#')),
  guide('Guides', 'steps', 'Steps', 'docs/steps.md'),
  guide('Guides', 'failures', 'Failures', 'docs/failures.md'),
  guide('Guides', 'running', 'Running in an app', 'docs/running.md'),
  guide('Guides', 'hooks', 'Hooks', 'docs/hooks.md'),
  guide('Guides', 'saving', 'After a crash', 'docs/saving.md'),
  guide('Guides', 'plugins', 'Plugins', 'docs/plugins.md', own('plugins.md')), // not in the repository yet
  guide('Guides', 'extending', 'Extending', 'docs/extending.md'),
  guide('Older versions', 'migrate', 'Coming from previous versions', 'docs/migration.md'),
];
