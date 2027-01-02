// What four visitors got, from demo-code/photo-upload/record.ts
import { flows } from '../browser/flows/photo-upload.js';
import runs from './photo-upload-runs.json';

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const runOf = ({ events, log, answer, answeredAt, files, records }) => ({
  events, log,
  outcome: [
    { at: answeredAt, text: `The visitor gets: ${answer}` },
    { at: Math.max(answeredAt, events.at(-1).t), text: `Left behind: ${count(files, 'file')}, ${count(records, 'record')}` },
  ],
});
export default {
  flows,
  cases: [
    { title: 'The database is down', run: runOf(runs.down) },
    { title: 'The scanner hangs once', run: runOf(runs.slow) },
    { title: 'The visitor leaves', run: runOf(runs.left) },
    { title: 'Everything works', run: runOf(runs.works) },
  ],
};
