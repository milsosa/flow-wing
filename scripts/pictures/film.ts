// Draws what a flow did as a small film: time runs to the right, each step has a line, and its answer is a marble on it.
// Inspired by the marble diagrams of Rx. The films come from real runs, so they can't show something that isn't true.
import { vi } from 'vitest';

type Look = 'ok' | 'failed' | 'undo' | 'saved';

interface Mark {
  readonly lane: string;
  readonly from: number;
  readonly to: number;
  readonly look: Look;
  readonly text: string;
}

/** Records what happens in a simulated second of work, so that every drawing is the same. */
export class Film {
  readonly marks: Mark[] = [];
  /** In the order they first started. */
  readonly lanes = new Set<string>();
  readonly events: { readonly at: number; readonly text: string }[] = [];
  private start = 0;
  private dead = false;

  now = () => Date.now() - this.start;

  /** A step that takes `ms`, and then answers, or fails if the answer is an error. */
  step =
    <In>(lane: string, ms: number | (() => number), answer: (input: In) => unknown, look: Look = 'ok') =>
    async (input: In, { signal }: { readonly signal: AbortSignal }) => {
      const from = this.now();
      this.lanes.add(lane);
      const value = await Promise.race([
        new Promise((resolve) => setTimeout(resolve, typeof ms === 'number' ? ms : ms())).then(() => answer(input)),
        new Promise<Error>((resolve) => signal.addEventListener('abort', () => resolve(signal.reason as Error))),
      ]);
      if (this.dead) return new Promise<never>(() => {});
      const failed = value instanceof Error;
      this.marks.push({
        lane,
        from,
        to: this.now(),
        look: failed ? 'failed' : look,
        text: failed ? '✕' : String(value),
      });
      if (failed) throw value;
      return value;
    };

  /** Marks an answer that was there already. */
  saved(lane: string, text: string) {
    this.marks.push({ lane, from: this.now(), to: this.now(), look: 'saved', text });
  }

  /** The process dies: nothing that is running now ever answers. */
  crash(running: string, from: number, text: string) {
    this.dead = true;
    this.marks.push({ lane: running, from, to: this.now(), look: 'failed', text: '' });
    this.events.push({ at: this.now(), text });
  }

  restart() {
    this.dead = false;
  }

  async record(run: () => Promise<unknown>) {
    vi.useFakeTimers();
    this.start = Date.now();
    const done = run();
    await vi.runAllTimersAsync();
    await done;
    vi.useRealTimers();
    return this;
  }
}

const colors: Record<Look, string> = { ok: '#15803d', failed: '#b91c1c', undo: '#b45309', saved: '#15803d' };
const sans = 'system-ui,-apple-system,Segoe UI,Helvetica,Arial,sans-serif';
const mono = 'ui-monospace,SFMono-Regular,Menlo,Consolas,monospace';
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const round = (n: number) => Math.round(n * 100) / 100;

const width = 760;
const left = 150;
const right = 80;
const laneHeight = 46;
const top = 62;

/** `pace` is how many simulated milliseconds pass in a second of film. */
export function draw(film: Film, { code, says, pace = 400 }: { code: string; says: string; pace?: number }): string {
  const lanes = [...film.lanes];
  const end = Math.max(...film.marks.map(({ to }) => to));
  const hold = 2.5;
  const seconds = end / pace + hold;
  const x = (ms: number) => round(left + (ms / end) * (width - left - right));
  const y = (lane: string) => top + laneHeight * lanes.indexOf(lane) + laneHeight / 2;
  const when = (ms: number) => round((ms / pace / seconds) * 100);
  const height = top + laneHeight * lanes.length + 44;

  const css: string[] = [];
  const animate = (frames: string, origin = '') => {
    const name = `m${css.length}`;
    css.push(
      `@keyframes ${name}{${frames}}.${name}{animation:${name} ${round(seconds)}s linear infinite${origin && `;transform-origin:${origin}`}}`,
    );
    return `class="${name}"`;
  };
  const appear = (ms: number, origin: string) => {
    const at = Math.max(when(ms), 0.01);
    return animate(
      `0%,${at}%{opacity:0;transform:scale(.3)}${round(at + 2)}%{opacity:1;transform:scale(1.15)}${round(at + 4)}%,100%{opacity:1;transform:scale(1)}`,
      origin,
    );
  };
  const text = (content: string, at: [number, number], style: string) =>
    `<text x="${at[0]}" y="${at[1]}" ${style}>${escape(content)}</text>`;

  const lines = lanes.flatMap((lane) => [
    text(lane, [left - 16, y(lane) + 5], `font-family="${sans}" font-size="14" fill="#1f2937" text-anchor="end"`),
    `<path d="M${left} ${y(lane)}H${width - 24}" stroke="#94a3b8" stroke-width="1.5" marker-end="url(#a)"/>`,
  ]);

  const bars = film.marks
    .filter(({ from, to }) => to > from)
    .map(({ lane, from, to, look }) => {
      const grow = `0%,${when(from)}%{transform:scaleX(0)}${when(to)}%,100%{transform:scaleX(1)}`;
      return `<rect ${animate(grow, `${x(from)}px 0`)} x="${x(from)}" y="${y(lane) - 5}" width="${round(x(to) - x(from))}" height="10" rx="5" fill="${look === 'undo' ? colors.undo : '#64748b'}" fill-opacity=".35"/>`;
    });

  const marbles = film.marks
    .filter(({ text }) => text)
    .map(({ lane, to, look, text: content }) => {
      const wide = Math.max(28, content.length * 8 + 16);
      const [cx, cy] = [x(to), y(lane)];
      const [fill, ink] = look === 'saved' ? ['#fff', colors.saved] : [colors[look], '#fff'];
      return (
        `<g ${appear(to, `${cx}px ${cy}px`)}>` +
        `<rect x="${round(cx - wide / 2)}" y="${cy - 14}" width="${wide}" height="28" rx="14" fill="${fill}" stroke="${colors[look]}" stroke-width="2"/>` +
        text(
          content,
          [cx, cy + 5],
          `font-family="${sans}" font-size="13" font-weight="600" fill="${ink}" text-anchor="middle"`,
        ) +
        '</g>'
      );
    });

  const bottom = top + laneHeight * lanes.length;
  const events = film.events.map(
    ({ at, text: content }) =>
      `<g ${appear(at, `${x(at)}px ${bottom}px`)}><path d="M${x(at)} ${top}V${bottom}" stroke="#b91c1c" stroke-width="2" stroke-dasharray="5 4"/>` +
      text(
        content,
        [x(at), top - 6],
        `font-family="${sans}" font-size="13" font-weight="600" fill="#b91c1c" text-anchor="middle"`,
      ) +
      '</g>',
  );

  const sweep = animate(
    `0%{transform:translateX(0);opacity:1}${when(end)}%{transform:translateX(${x(end) - left}px);opacity:1}${round(when(end) + 3)}%,100%{transform:translateX(${x(end) - left}px);opacity:0}`,
  );

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escape(says)}">`,
    `<style>${css.join('')}@media (prefers-reduced-motion:reduce){*{animation:none!important}}</style>`,
    '<defs><marker id="a" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="7" markerHeight="7" orient="auto"><path d="M0 0L8 4L0 8z" fill="#94a3b8"/></marker></defs>',
    `<rect width="${width}" height="${height}" rx="12" fill="#f8fafc"/>`,
    text(code, [24, 32], `font-family="${mono}" font-size="14" font-weight="600" fill="#1d4ed8" xml:space="preserve"`),
    ...lines,
    `<g opacity="0" ${sweep}><path d="M${left} ${top}V${bottom}" stroke="#1d4ed8" stroke-width="1.5"/></g>`,
    ...bars,
    ...marbles,
    ...events,
    text(says, [24, height - 16], `font-family="${sans}" font-size="13" fill="#475569"`),
    '</svg>\n',
  ].join('\n');
}
