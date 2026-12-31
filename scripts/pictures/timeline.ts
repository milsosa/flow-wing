// Draws a film as an SVG: a line for each step, and time from left to right. It plays when the reader looks at it.
import type { Film, Mark } from './film.ts';

const width = 640;
const axisStart = 145; // where time starts
const axisEnd = 600; // where the last step ends
const laneHeight = 44;
const [ink, grey, faint] = ['#374151', '#6b7280', '#e5e7eb'];
const colors = { done: '#1d4ed8', failed: '#dc2626', undone: '#d97706' };
const simulatedMsPerSecond = 420; // simulated milliseconds in a second of the animation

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
const drawText = (content: string, x: number, y: number, style: Style = {}) =>
  `<text x="${round(x)}" y="${round(y)}"${attributes({ fill: ink, ...style })}>${content}</text>`;
const drawLine = (d: string, style: Style = {}) =>
  `<path d="${d}"${attributes({ stroke: grey, fill: 'none', ...style })}/>`;
const drawDot = (x: number, y: number, color: string) =>
  `<circle cx="${x}" cy="${y}" r="5" fill="${color}" stroke="${color}" stroke-width="2"/>`;
const drawCross = (x: number, y: number) =>
  drawLine(`M${x - 5} ${y - 5}l10 10m0 -10l-10 10`, { stroke: colors.failed, 'stroke-width': 2 });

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
    return this.end / simulatedMsPerSecond + 2.5; // the last frame stays for a while
  }

  private percent(ms: number) {
    return Math.max(round((ms / simulatedMsPerSecond / this.seconds) * 100), 0.01);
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
  const x = (ms: number) => round(axisStart + (ms / end) * (axisEnd - axisStart));
  const y = (lane: string) => axis + laneHeight * lanes.indexOf(lane) + 30;
  const animations = new Animations(end, prefix);
  const smallText = { fill: grey, 'font-size': 12 };
  const svgParts = [drawText(title, 0, 15, { fill: '#111827', 'font-weight': 600 })];
  if (aside) svgParts.push(drawText(aside, 632, 15, { ...smallText, 'text-anchor': 'end' }));

  // The time axis.
  svgParts.push(drawText(`steps of <tspan font-weight="600">${flow}</tspan>`, 0, axis - 8, smallText));
  svgParts.push(drawText('time', 632, axis - 8, { ...smallText, 'text-anchor': 'end' }));
  svgParts.push(drawLine(`M${axisStart} ${axis}H632m-5 -4l5 4l-5 4`));
  const tickInterval = [200, 500, 1000].find((step) => end / step <= 6) ?? 1000;
  for (let ms = 0; ms <= end; ms += tickInterval) {
    svgParts.push(drawLine(`M${x(ms)} ${axis - 4}V${axis}`));
    const label = ms === 0 ? '0' : `${ms / 1000} s`;
    const overlapsTimeLabel = x(ms) > 555; // too close to the word "time"
    if (!overlapsTimeLabel) svgParts.push(drawText(label, x(ms), axis - 8, { ...smallText, 'text-anchor': 'middle' }));
  }

  for (const lane of lanes) {
    svgParts.push(drawLine(`M${axisStart} ${y(lane)}H${axisEnd}`, { stroke: faint }), drawText(lane, 0, y(lane) + 5));
    if (notes[lane]) svgParts.push(drawText(notes[lane], 0, y(lane) + 19, { ...smallText, 'font-size': 11 }));
  }

  let hasWait = false;
  for (const mark of marks) {
    const { look, text } = mark;
    const [from, to, middle] = [x(mark.from), x(mark.to), y(mark.lane)];
    const color = colors[look];
    const bar = `<rect x="${from}" y="${middle - 1}" width="${round(to - from)}" height="2" fill="${look === 'failed' ? colors.done : color}"/>`;
    svgParts.push(animations.grow(bar, mark, from));

    const tries = marks.filter((other) => other.lane === mark.lane && other.look !== 'undone');
    const tryNumber = tries.indexOf(mark) + 1;
    if (tries.length > 1 && tryNumber > 0) {
      const above = { ...smallText, 'font-size': 11, 'text-anchor': 'middle' };
      svgParts.push(animations.appear(drawText(`try ${tryNumber}`, (from + to) / 2, middle - 8, above), mark.from));
      const nextTry = tries[tryNumber];
      if (nextTry && x(nextTry.from) - to > 12) {
        hasWait = true;
        const wait = drawLine(`M${to + 8} ${middle}H${x(nextTry.from)}`, {
          'stroke-width': 2,
          'stroke-dasharray': '2 4',
        });
        svgParts.push(animations.appear(wait, mark.to));
      }
    }

    if (look === 'failed') {
      const why = drawText(text ?? '', to, middle + 18, { fill: color, 'font-size': 11, 'text-anchor': 'middle' });
      svgParts.push(animations.appear(drawCross(to, middle) + why, mark.to));
      continue;
    }
    svgParts.push(animations.appear(drawDot(to, middle, color), mark.to));
    if (text) {
      const answer = drawText(text, to, middle - 10, { fill: color, 'font-size': 12, 'text-anchor': text.length > 9 ? 'end' : 'middle' }); // prettier-ignore
      svgParts.push(animations.appear(answer, mark.to));
    }
  }

  const hasMark = (look: Mark['look']) => marks.some((mark) => mark.look === look);
  const legend = [
    { sign: drawDot, color: colors.done, label: 'done', shown: true },
    { sign: drawCross, label: 'failed', shown: hasMark('failed') },
    { sign: drawDot, color: colors.undone, label: 'undone', shown: hasMark('undone') },
    {
      sign: (cx: number, cy: number) =>
        drawLine(`M${cx - 6} ${cy}h16`, { 'stroke-width': 2, 'stroke-dasharray': '2 4' }),
      label: 'waiting to try again',
      shown: hasWait,
    },
  ].filter(({ shown }) => shown);
  if (legend.length === 1) return { svg: svgParts.join('\n'), css: animations.css, height: bottom };
  let legendX = axisStart;
  for (const { sign, color = '', label } of legend) {
    svgParts.push(sign(legendX, bottom + 14, color), drawText(label, legendX + 14, bottom + 18, smallText));
    legendX += 36 + label.length * 6.2;
  }
  return { svg: svgParts.join('\n'), css: animations.css, height: bottom + 24 };
}

/** One or more films under each other, on the same clock, on a white card that also reads on a dark page. */
export function draw(label: string, ...timelines: readonly Timeline[]): string {
  const end = Math.max(...timelines.map(({ film }) => film.end));
  const css: string[] = [];
  const films: string[] = [];
  let height = 0;
  for (const [index, timeline] of timelines.entries()) {
    const drawing = drawFilm(timeline, end, `f${index}s`);
    css.push(...drawing.css);
    films.push(`<g transform="translate(0 ${height})">\n${drawing.svg}\n</g>`);
    height += drawing.height + 30;
  }
  const [w, h] = [width + 40, height + 2];
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-20 -16 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${label}" font-family="system-ui,-apple-system,Segoe UI,Helvetica,Arial,sans-serif" font-size="14">
<style>${css.join('')}@media (prefers-reduced-motion:reduce){*{animation:none!important}}</style>
<rect x="-20" y="-16" width="${w}" height="${h}" rx="12" fill="#fff"/>
${films.join('\n')}
</svg>
`;
}
