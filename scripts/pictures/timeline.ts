// Draws a film as an SVG: a line for each step, and time from left to right. It plays when the reader looks at it.
import type { Film, Mark } from './film.ts';

const width = 640;
const left = 145; // where time starts
const right = 600; // where the last step ends
const laneHeight = 44;
const [ink, grey, faint] = ['#374151', '#6b7280', '#e5e7eb'];
const colors = { done: '#1d4ed8', failed: '#dc2626', undone: '#d97706' };
const pace = 420; // simulated milliseconds in a second of the animation

export interface Timeline {
  readonly title: string;
  readonly flow: string;
  readonly film: Film;
  /** Small text at the top right. */
  readonly aside?: string;
  /** Small text under the name of a step. */
  readonly notes?: Readonly<Record<string, string>>;
}

const round = (n: number) => Math.round(n * 100) / 100;

type Style = Readonly<Record<string, string | number>>;
const attributes = (style: Style) =>
  Object.entries(style)
    .map(([name, value]) => ` ${name}="${value}"`)
    .join('');
const words = (content: string, x: number, y: number, style: Style = {}) =>
  `<text x="${round(x)}" y="${round(y)}"${attributes({ fill: ink, ...style })}>${content}</text>`;
const line = (d: string, style: Style = {}) =>
  `<path d="${d}"${attributes({ stroke: grey, fill: 'none', ...style })}/>`;
const dot = (x: number, y: number, color: string) =>
  `<circle cx="${x}" cy="${y}" r="5" fill="${color}" stroke="${color}" stroke-width="2"/>`;
const cross = (x: number, y: number) =>
  line(`M${x - 5} ${y - 5}l10 10m0 -10l-10 10`, { stroke: colors.failed, 'stroke-width': 2 });

/** CSS animations, all as long as the whole film, so that they stay in step. */
class Animations {
  readonly css: string[] = [];
  private readonly end: number;
  private readonly prefix: string;

  constructor(end: number, prefix: string) {
    this.end = end;
    this.prefix = prefix;
  }

  private get seconds() {
    return this.end / pace + 2.5; // the last frame stays for a while
  }

  private percent(ms: number) {
    return Math.max(round((ms / pace / this.seconds) * 100), 0.01);
  }

  private animate(content: string, frames: string, origin = '0 0') {
    const name = `${this.prefix}${this.css.length}`;
    this.css.push(
      `@keyframes ${name}{${frames}}.${name}{animation:${name} ${round(this.seconds)}s linear infinite;transform-origin:${origin}}`,
    );
    return `<g class="${name}">${content}</g>`;
  }

  appear(content: string, ms: number) {
    const from = this.percent(ms);
    return this.animate(content, `0%,${from}%{opacity:0}${round(from + 1.5)}%,100%{opacity:1}`);
  }

  grow(content: string, { from, to }: Mark, x: number) {
    const frames = `0%,${this.percent(from)}%{transform:scaleX(0)}${this.percent(to)}%,100%{transform:scaleX(1)}`;
    return this.animate(content, frames, `${x}px 0`);
  }
}

/** One film. `end` is where its time axis ends, and `prefix` keeps its animations apart from those of other films. */
function drawFilm({ title, flow, film, aside, notes = {} }: Timeline, end: number, prefix: string) {
  const { lanes, marks } = film;
  const axis = 52;
  const bottom = axis + laneHeight * lanes.length + 8;
  const x = (ms: number) => round(left + (ms / end) * (right - left));
  const y = (lane: string) => axis + laneHeight * lanes.indexOf(lane) + 30;
  const animations = new Animations(end, prefix);
  const small = { fill: grey, 'font-size': 12 };
  const out = [words(title, 0, 15, { fill: '#111827', 'font-weight': 600 })];
  if (aside) out.push(words(aside, 632, 15, { ...small, 'text-anchor': 'end' }));

  // The time axis.
  out.push(words(`steps of <tspan font-weight="600">${flow}</tspan>`, 0, axis - 8, small));
  out.push(words('time', 632, axis - 8, { ...small, 'text-anchor': 'end' }));
  out.push(line(`M${left} ${axis}H632m-5 -4l5 4l-5 4`));
  const every = [200, 500, 1000].find((step) => end / step <= 6) ?? 1000;
  for (let ms = 0; ms <= end; ms += every) {
    out.push(line(`M${x(ms)} ${axis - 4}V${axis}`));
    const label = ms === 0 ? '0' : `${ms / 1000} s`;
    const crowded = x(ms) > 555; // too close to the word "time"
    if (!crowded) out.push(words(label, x(ms), axis - 8, { ...small, 'text-anchor': 'middle' }));
  }

  for (const lane of lanes) {
    out.push(line(`M${left} ${y(lane)}H${right}`, { stroke: faint }), words(lane, 0, y(lane) + 5));
    if (notes[lane]) out.push(words(notes[lane], 0, y(lane) + 19, { ...small, 'font-size': 11 }));
  }

  let waited = false;
  for (const mark of marks) {
    const { look, text } = mark;
    const [from, to, middle] = [x(mark.from), x(mark.to), y(mark.lane)];
    const color = colors[look];
    const bar = `<rect x="${from}" y="${middle - 1}" width="${round(to - from)}" height="2" fill="${look === 'failed' ? colors.done : color}"/>`;
    out.push(animations.grow(bar, mark, from));

    const tries = marks.filter((other) => other.lane === mark.lane && other.look !== 'undone');
    const nth = tries.indexOf(mark) + 1;
    if (tries.length > 1 && nth > 0) {
      const above = { ...small, 'font-size': 11, 'text-anchor': 'middle' };
      out.push(animations.appear(words(`try ${nth}`, (from + to) / 2, middle - 8, above), mark.from));
      const next = tries[nth];
      if (next && x(next.from) - to > 12) {
        waited = true;
        const wait = line(`M${to + 8} ${middle}H${x(next.from)}`, { 'stroke-width': 2, 'stroke-dasharray': '2 4' });
        out.push(animations.appear(wait, mark.to));
      }
    }

    if (look === 'failed') {
      const why = words(text ?? '', to, middle + 18, { fill: color, 'font-size': 11, 'text-anchor': 'middle' });
      out.push(animations.appear(cross(to, middle) + why, mark.to));
      continue;
    }
    out.push(animations.appear(dot(to, middle, color), mark.to));
    if (text) {
      const answer = words(text, to, middle - 10, { fill: color, 'font-size': 12, 'text-anchor': text.length > 9 ? 'end' : 'middle' }); // prettier-ignore
      out.push(animations.appear(answer, mark.to));
    }
  }

  const has = (look: Mark['look']) => marks.some((mark) => mark.look === look);
  const legend = [
    { sign: dot, color: colors.done, label: 'done', shown: true },
    { sign: cross, label: 'failed', shown: has('failed') },
    { sign: dot, color: colors.undone, label: 'undone', shown: has('undone') },
    {
      sign: (cx: number, cy: number) => line(`M${cx - 6} ${cy}h16`, { 'stroke-width': 2, 'stroke-dasharray': '2 4' }),
      label: 'waiting to try again',
      shown: waited,
    },
  ].filter(({ shown }) => shown);
  if (legend.length === 1) return { svg: out.join('\n'), css: animations.css, height: bottom };
  let at = left;
  for (const { sign, color = '', label } of legend) {
    out.push(sign(at, bottom + 14, color), words(label, at + 14, bottom + 18, small));
    at += 36 + label.length * 6.2;
  }
  return { svg: out.join('\n'), css: animations.css, height: bottom + 24 };
}

/** One or more films under each other, on the same clock, on a white card that also reads on a dark page. */
export function draw(label: string, ...timelines: readonly Timeline[]): string {
  const end = Math.max(...timelines.map(({ film }) => film.end));
  const css: string[] = [];
  const films: string[] = [];
  let height = 0;
  for (const [index, timeline] of timelines.entries()) {
    const drawn = drawFilm(timeline, end, `f${index}s`);
    css.push(...drawn.css);
    films.push(`<g transform="translate(0 ${height})">\n${drawn.svg}\n</g>`);
    height += drawn.height + 30;
  }
  const [w, h] = [width + 40, height + 2];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-20 -16 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${label}" font-family="system-ui,-apple-system,Segoe UI,Helvetica,Arial,sans-serif" font-size="14">
<style>${css.join('')}@media (prefers-reduced-motion:reduce){*{animation:none!important}}</style>
<rect x="-20" y="-16" width="${w}" height="${h}" rx="12" fill="#fff"/>
${films.join('\n')}
</svg>
`;
}
