// Draws docs/order-failures.svg from the results of the tests.
import { calls, failures } from './simulation.ts';
import type { Call, Fault, Result } from './simulation.ts';

export interface Results {
  readonly singles: readonly { readonly fault: Fault; readonly result: Result }[];
  readonly pairs: readonly { readonly pair: readonly [Fault, Fault]; readonly result: Result }[];
}

const looks: Record<Result, { fill: string; ink: string; icon: string; meaning: string }> = {
  shipped: { fill: '#dcfce7', ink: '#166534', icon: '✓', meaning: 'Shipped, and charged once' },
  rejected: { fill: '#dbeafe', ink: '#1e40af', icon: '↩', meaning: 'Cancelled, and nothing is left behind' },
  'needs attention': { fill: '#fef3c7', ink: '#92400e', icon: '!', meaning: 'Can’t be finished, so a person is told' },
};
const outcomes = Object.keys(looks) as Result[];

const left = 180;
const width = 1000;

const text = (x: number, y: number, content: string, size = 13, color = '#1f2937', anchor = 'middle', weight = 400) =>
  `<text x="${x}" y="${y}" font-size="${size}" fill="${color}" text-anchor="${anchor}" font-weight="${weight}">${content}</text>`;
const box = (x: number, y: number, w: number, h: number, fill: string) =>
  `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="4" fill="${fill}"/>`;

export function draw({ singles, pairs }: Results) {
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} 1330" width="${width}" height="1330" font-family="system-ui,-apple-system,Segoe UI,Helvetica,Arial,sans-serif" role="img" aria-label="How an order ends for every failure of every call, and for every pair of failures">
<rect width="${width}" height="1330" rx="12" fill="#ffffff"/>
${[...legend(), ...drawSingles(singles, 130), ...drawPairs(pairs, 745)].join('\n')}
</svg>
`;
}

function legend() {
  return [
    text(24, 38, 'How an order ends when things go wrong', 20, '#1f2937', 'start', 600),
    ...outcomes.flatMap((outcome, i) => {
      const { fill, ink, icon, meaning } = looks[outcome];
      const x = 24 + i * 290;
      return [
        box(x, 56, 26, 24, fill),
        text(x + 13, 73, icon, 14, ink, 'middle', 700),
        text(x + 34, 73, meaning, 13, '#475569', 'start'),
      ];
    }),
  ];
}

/** One row per call, one column per failure: what happens if it fails once, for a minute, or for good. */
function drawSingles(singles: Results['singles'], top: number) {
  const cell = 99;
  const row = 42;
  return [
    text(24, top, 'One failure', 16, '#1f2937', 'start', 600),
    text(
      24,
      top + 20,
      'From left to right: it fails once, for a minute, or for good. A refusal is final, and a crash happens once.',
      13,
      '#475569',
      'start',
    ),
    ...failures.map((failure, i) => text(left + i * cell + 46, top + 50, failure, 12, '#475569')),
    ...calls.flatMap((call, i) => {
      const y = top + 62 + i * row;
      return [
        text(24, y + 24, call, 13, '#1f2937', 'start', 500),
        ...failures.flatMap((failure, j) => {
          const found = singles.filter(
            ({ fault }) => fault.call === call && fault.failure === failure && fault.times !== 'later',
          );
          const w = (92 - (found.length - 1) * 2) / found.length;
          return found.flatMap(({ result }, k) => {
            const x = left + j * cell + k * (w + 2);
            const { fill, ink, icon } = looks[result];
            return [box(x, y, w, row - 4, fill), text(x + w / 2, y + 24, icon, 15, ink, 'middle', 700)];
          });
        }),
      ];
    }),
    text(
      24,
      top + 544,
      'In the last four rows, the courier refuses the parcel first, because that is when they run.',
      12,
      '#475569',
      'start',
    ),
  ];
}

/** One cell for every two calls: how the orders ended, over all the ways in which those two can fail. */
function drawPairs(pairs: Results['pairs'], top: number) {
  const cell = 73;
  const row = 42;
  const between = (a: Call, b: Call) =>
    pairs.filter(({ pair: [x, y] }) => (x.call === a && y.call === b) || (x.call === b && y.call === a));
  return [
    text(24, top, `Two failures: ${pairs.length.toLocaleString('en')} combinations`, 16, '#1f2937', 'start', 600),
    text(
      24,
      top + 20,
      'Each bar shows how the orders ended, over every way in which those two calls can fail. The number is how many ways.',
      13,
      '#475569',
      'start',
    ),
    ...calls.flatMap((call, i) =>
      call.split(' ').map((word, line) => text(left + i * cell + 34, top + 38 + line * 14, word, 12, '#475569')),
    ),
    ...calls.flatMap((a, i) => {
      const y = top + 62 + i * row;
      return [
        text(24, y + 24, a, 13, '#1f2937', 'start', 500),
        ...calls.slice(0, i + 1).flatMap((b, j) => {
          const cases = between(a, b);
          let x = left + j * cell;
          const bars = outcomes.map((outcome) => {
            const w = (69 * cases.filter(({ result }) => result === outcome).length) / cases.length;
            const bar = w ? box(x, y, Math.round((w - 1.5) * 10) / 10, 20, strong[outcome]) : '';
            x = Math.round((x + w) * 10) / 10;
            return bar;
          });
          return [...bars.filter(Boolean), text(left + j * cell + 34, y + 33, String(cases.length), 11, '#475569')];
        }),
      ];
    }),
    text(24, top + 544, 'Where both calls are undos, the courier refuses the parcel here too.', 12, '#475569', 'start'),
  ];
}

/** The same colors, dark enough for a thin bar. */
const strong: Record<Result, string> = { shipped: '#22a35a', rejected: '#4f83e3', 'needs attention': '#f2b01e' };
