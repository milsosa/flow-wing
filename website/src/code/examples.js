// The example scripts of the repository, collected by tools/collect-examples. All that the pages say about them comes from there
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { repository } from '../../repository.js';
import { placeEvents } from '../browser/flow-events.js';
import collected from '../data/examples.json';

/** The runs were recorded with this code. If a script has changed since, they may show something that no longer happens. */
for (const { path, code } of collected.flatMap(({ files }) => files)) {
  if (readFileSync(join(repository, path), 'utf8') !== code)
    throw new Error(`${path} has changed. Record it again: pnpm examples, in website/`);
}

/** What a demo shows of an example: its recorded runs, with each event at its step in the code. */
const runsOf = ({ script, flows, cases }) => ({
  flows,
  cases: cases.map(({ title, flow, events, log, outcome }) => {
    try {
      return {
        title,
        flow,
        run: {
          events: placeEvents(
            events,
            flows.find(({ name }) => name === flow),
          ),
          log,
          outcome: [outcome],
        },
      };
    } catch (error) {
      throw new Error(`${script}, the case "${title}": ${error.message}`);
    }
  }),
});

/** The page says already what the opening comment of a script says. */
const withoutTitle = (code) => code.replace(/^(\/\/.*\n)+/, '');

export const examples = collected.map((example) => ({
  ...example,
  page: `example-${example.name}.html`,
  caseTitles: example.cases.map(({ title }) => title),
  files: example.files.map(({ path, code }) => ({
    path,
    code: path === example.shown && path === example.script ? withoutTitle(code) : code,
  })),
  recorded: runsOf(example),
  more:
    example.readme && readFileSync(join(repository, example.readme), 'utf8').replace(/^# .*\n/, '## More about it\n'),
}));

/** All pages with an example, in their order. The use case is written by hand. */
export const examplePages = [
  ...examples.map(({ page, title }) => ({ page, title })),
  { page: 'photo-upload.html', title: 'Accept a photo' },
];
