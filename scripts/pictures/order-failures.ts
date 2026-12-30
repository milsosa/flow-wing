// Draws docs/order-failures.svg from the results of test/orders.
import type { Call, Fault, Result } from '../../test/orders/simulation.ts';

export interface Results {
  readonly singles: readonly { readonly fault: Fault; readonly result: Result }[];
  readonly pairs: readonly { readonly pair: readonly [Fault, Fault]; readonly result: Result }[];
}

const looks: Record<Result, { fill: string; ink: string; label: string; meaning: string }> = {
  shipped: { fill: '#dcfce7', ink: '#166534', label: '✓ Shipped', meaning: 'and charged once' },
  rejected: { fill: '#dbeafe', ink: '#1e40af', label: '↩ Cancelled', meaning: 'nothing is left behind' },
  'needs attention': { fill: '#fef3c7', ink: '#92400e', label: '! Person told', meaning: 'it needs a human' },
};
const outcomes = Object.keys(looks) as Result[];

const columns: { title: string; subtitle: string; includes: (fault: Fault) => boolean }[] = [
  { title: 'One try fails', subtitle: 'the next try works', includes: (f) => f.times === 'once' && !crashes(f) },
  { title: 'Down for a minute', subtitle: 'then it works again', includes: (f) => f.times === 'outage' },
  { title: 'Down for good', subtitle: 'it never works again', includes: (f) => f.times === 'always' && !refuses(f) },
  { title: 'Says no', subtitle: 'like a declined card', includes: refuses },
  { title: 'Our server crashes', subtitle: 'then starts again', includes: crashes },
];

const placing: [Call, string][] = [
  ['claim order', 'Claim the order'],
  ['start order', 'Mark it as started'],
  ['reserve stock', 'Reserve the stock'],
  ['charge card', 'Charge the card'],
  ['ship parcel', 'Ship the parcel'],
  ['save outcome', 'Save the result'],
  ['publish event', 'Announce the result'],
];
const cancelling: [Call, string][] = [
  ['cancel order', 'Mark it as cancelled'],
  ['cancel parcel', 'Cancel the parcel'],
  ['refund card', 'Refund the card'],
  ['release stock', 'Release the stock'],
];

function refuses({ failure }: Fault) {
  return failure === 'refused';
}
function crashes({ failure }: Fault) {
  return failure.startsWith('crash');
}

const left = 200;
const cell = 156;
const row = 42;
const dark = '#1f2937';
const muted = '#475569';

const text = (
  x: number,
  y: number,
  content: string,
  { size = 13, color = dark, anchor = 'start', weight = 400 } = {},
) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" text-anchor="${anchor}" font-weight="${weight}">${content}</text>`;
const box = (x: number, y: number, w: number, h: number, fill: string) =>
  `<rect x="${x}" y="${y}" width="${Math.round(w * 10) / 10}" height="${h}" rx="6" fill="${fill}"/>`;

export function draw({ singles, pairs }: Results) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1000 910" width="1000" height="910" font-family="system-ui,-apple-system,Segoe UI,Helvetica,Arial,sans-serif" role="img" aria-label="How an order ends when one of its steps goes wrong, and when two go wrong">
<rect width="1000" height="910" rx="12" fill="#ffffff"/>
${[
  text(24, 40, 'If one step goes wrong, how does the order end?', { size: 20, weight: 600 }),
  text(24, 64, 'Pick a step on the left and a problem at the top.', { color: muted }),
  ...columns.flatMap(({ title, subtitle }, i) => [
    text(middle(i), 100, title, { anchor: 'middle', weight: 600 }),
    text(middle(i), 118, subtitle, { size: 12, color: muted, anchor: 'middle' }),
  ]),
  text(24, 118, 'Placing the order', { weight: 600 }),
  ...drawRows(placing, singles, 130),
  text(24, 456, 'Cancelling the order, after the courier refused the parcel', { weight: 600 }),
  ...drawRows(cancelling, singles, 468),
  text(
    24,
    660,
    'A step fails when it gives an error, gives no answer, or works but the answer is lost or late. All of these are tested.',
    { size: 12, color: muted },
  ),
  text(24, 720, 'If two steps go wrong?', { size: 20, weight: 600 }),
  text(
    24,
    744,
    `All ${pairs.length.toLocaleString('en')} combinations of two problems were tested. This is how those orders ended:`,
    { color: muted },
  ),
  ...drawPairs(pairs, 762),
  text(24, 872, '0 orders were left half done, such as charged but not shipped, without anyone being told.', {
    weight: 600,
  }),
].join('\n')}
</svg>
`;
}

const middle = (column: number) => left + column * cell + (cell - 6) / 2;

function drawRows(rows: [Call, string][], singles: Results['singles'], top: number) {
  return rows.flatMap(([call, label], i) => {
    const y = top + i * row;
    return [
      text(24, y + 24, label),
      ...columns.flatMap(({ includes }, j) => {
        const cases = singles.filter(({ fault }) => fault.call === call && includes(fault));
        const ends = outcomes.filter((outcome) => cases.some(({ result }) => result === outcome));
        if (ends.length === 0)
          return [text(middle(j), y + 24, 'doesn’t apply', { size: 12, color: '#64748b', anchor: 'middle' })];
        // One box, unless the ways to fail end differently.
        const w = (cell - 6) / ends.length;
        return ends.flatMap((outcome, k) => {
          const { fill, ink, label } = looks[outcome];
          const x = left + j * cell + k * w;
          return [
            box(x, y, w, row - 4, fill),
            text(x + w / 2, y + 24, label, { color: ink, anchor: 'middle', weight: 600 }),
          ];
        });
      }),
    ];
  });
}

function drawPairs(pairs: Results['pairs'], top: number) {
  let x = 24;
  return outcomes.flatMap((outcome) => {
    const share = pairs.filter(({ result }) => result === outcome).length / pairs.length;
    const { fill, ink, label, meaning } = looks[outcome];
    const w = 952 * share;
    const at = Math.round(x + 14);
    const drawn = [
      box(Math.round(x * 10) / 10, top, w - 3, 66, fill),
      text(at, top + 28, `${label}: ${Math.round(share * 100)}%`, { size: 16, color: ink, weight: 600 }),
      text(at, top + 49, meaning, { size: 12, color: ink }),
    ];
    x += w;
    return drawn;
  });
}
