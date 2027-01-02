// Draws the calls of one run over time. Both pages use it.
export const escape = (text) => String(text).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

const LETTER = 3.9; // how much of a narrow lane one letter of a note takes, in percent

/** The marks for one lane. `slow` is how many times slower than the real run it is replayed. */
export function marks(calls, total, slow) {
  let above = -100; // where the last notes above and under the line end
  let below = -100;
  return calls
    .map(({ from, to, end, note: outcome }, index) => {
      const note = outcome === 'done' ? '' : outcome; // its dot says that already
      const at = (100 * from) / total;
      const till = (100 * to) / total;
      const wide = LETTER * note.length;
      const [side, left] = till > 86 ? ['last', till - wide] : till < 10 ? ['first', till] : ['', till - wide / 2]; // at the ends a note grows inwards
      const under = left < above;
      const shown = !under || left >= below; // no room on either side: the mark says enough
      if (!under) above = left + wide;
      else if (shown) below = left + wide;
      const place = `${side} ${under ? 'under' : ''}`;
      const start = `--t:${Math.round(from * slow)}ms;--d:${Math.max(1, Math.round((to - from) * slow))}ms`;
      const stop = `left:${till}%;--t:${Math.round(to * slow)}ms`;
      // After a failure the same call is made again: the wait before it is a part of the run
      const last = calls[index - 1];
      const waited =
        last && ['failed', 'stopped'].includes(last.end) && end !== 'undone' ? at - (100 * last.to) / total : 0;
      const pause = last?.gap ?? 'waits';
      const hasRoom =
        index === 1 && waited > 12 && !(under && shown && left < at - waited / 2 + (LETTER * pause.length) / 2);
      const wait =
        waited > 0
          ? `<span class="waiting">
        <span class="bar" style="left:${at - waited}%;width:${waited}%;--t:${Math.round(last.to * slow)}ms;--d:${Math.max(1, Math.round((from - last.to) * slow))}ms"></span>
        ${hasRoom ? `<span class="note under" style="left:${at - waited / 2}%;--t:${Math.round(last.to * slow)}ms">${pause}</span>` : ''}
      </span>`
          : '';
      return `${wait}<span class="${end}">
        <span class="bar" style="left:${at}%;width:${till - at}%;${start}"></span>
        <span class="end" style="${stop}"></span>
        ${outcome === 'done' ? '<span class="hidden">done</span>' : shown ? `<span class="note ${place}" style="${stop}">${escape(note)}</span>` : ''}
      </span>`;
    })
    .join('');
}

export function axis(total) {
  const step = [50, 100, 250, 500, 1000].find((size) => total / size <= 3) ?? 2000;
  const label = (ms) => (ms === 0 ? '0' : step >= 500 ? `${ms / 1000} s` : `${ms} ms`);
  const ticks = [];
  for (let ms = 0; ms <= total * 0.95; ms += step)
    ticks.push(`<span style="left:${(100 * ms) / total}%">${label(ms)}</span>`);
  return ticks.join('');
}

/** A line of `logTo`: how the step ended gets the color that it has in the lanes. */
export const logLine = (text) =>
  escape(text).replace(
    /^(\s*)(ok|failed|cancelled|handled)\b/,
    (_, space, word) =>
      `${space}<span class="${word !== 'ok' ? 'failed' : / undo /.test(text) ? 'undone' : 'done'}">${word}</span>`,
  );

/** The log of a run as a terminal shows it, after the command that started it, if there is one. */
export const logLines = (command, lines) =>
  [
    ...(command ? [`<span class="command">$ ${escape(command)}</span>`] : []),
    ...lines.map(
      ({ at, text, command }) =>
        `<span class="late${command ? ' command' : ''}" style="--t:${at}ms">${command ? `$ ${escape(text)}` : logLine(text)}</span>`,
    ),
  ].join('\n');
