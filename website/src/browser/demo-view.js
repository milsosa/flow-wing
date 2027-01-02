// One demo, the same on every page: cases to choose from, the run as a timeline or a diagram, and the code and the log in tabs.
// Demo.astro writes the box with its code. This fills in the rest. One player moves everything in it.
import fine from 'lucide-static/icons/check.svg?raw';
import open from 'lucide-static/icons/chevron-down.svg?raw';
import slowly from 'lucide-static/icons/clock.svg?raw';
import trouble from 'lucide-static/icons/triangle-alert.svg?raw';
import { callsOf, standingAt, stepsOf } from './flow-events.js';
import { flowView } from './flow-view.js';
import { player } from './player.js';
import { axis, escape, logLines, marks } from './timeline.js';

/** How many times slower than the real run it is shown: most runs take four seconds to watch. Short ones are not stretched too far. */
function slowdown(total) {
  const watched = Math.min(Math.max(total * 2, 4000), Math.max(total * 50, 1000));
  return watched / total;
}

/** The buttons of a switch show one of the panels that `data-panel` names. The others keep running, so nothing loses its place. */
function connectSwitch(box, buttons) {
  const show = (name) => {
    for (const button of buttons.children) {
      const chosen = button.dataset.shows === name;
      button.setAttribute('aria-pressed', chosen);
      box.querySelector(`[data-panel=${button.dataset.shows}]`).classList.toggle('away', !chosen);
    }
  };
  buttons.addEventListener('click', ({ target }) => target.dataset.shows && show(target.dataset.shows));
  return show;
}

/** The files of a demo that has several. One is shown at a time, and its name is always in view: the list opens below it. Gives a function that shows a file by its anchor, if there is one. */
function connectFiles(box) {
  const tree = box.querySelector('.files');
  if (!tree) return () => false;
  const toggle = box.querySelector('.open-file');
  toggle.addEventListener('click', () => {
    tree.hidden = !tree.hidden;
    toggle.setAttribute('aria-expanded', !tree.hidden);
  });
  tree.dataset.main = tree.querySelector('[aria-pressed=true]').dataset.file; // the one with the flows
  const show = (name) => {
    const wanted = tree.querySelector(`[data-file="${CSS.escape(name)}"]`);
    if (!wanted) return false;
    for (const button of tree.querySelectorAll('button')) button.setAttribute('aria-pressed', button === wanted);
    toggle.querySelector('.file-name').textContent = wanted.textContent;
    for (const source of box.querySelectorAll('[data-of]')) source.classList.toggle('away', source.dataset.of !== name);
    return true;
  };
  tree.addEventListener('click', ({ target }) => target.dataset.file && show(target.dataset.file));
  // A name from another file leads to its definition
  box.querySelector('.code-panel').addEventListener('click', (event) => {
    const link = event.target.closest('a[data-line]');
    if (!link) return;
    event.preventDefault();
    const name = link.hash.slice(1);
    show(name);
    const source = box.querySelector(`[data-of="${CSS.escape(name)}"]`);
    const lines = source.querySelectorAll('.line');
    const line = lines[link.dataset.line];
    for (const one of lines) one.classList.toggle('picked', one === line);
    const fold = line.closest('details');
    if (fold) fold.open = true;
    source.scrollTop = line.offsetTop - source.clientHeight / 4;
    source.focus({ preventScroll: true });
  });
  return show;
}

/** What is in the journal: each row comes when it was saved, and says so when it was read back. */
const savedRows = (rows, slow) =>
  rows
    .map(({ at, name, result, read }) => {
      const late = (time) => `class="late" style="--t:${Math.round(time * slow)}ms"`;
      return `<li ${late(at)}><span>${escape(name)}</span> <code>${escape(result)}</code>${read === undefined ? '' : ` <em ${late(read)}>read back, not run again</em>`}</li>`;
    })
    .join('');

/** The code: marks what is running, what failed and what was undone, and the step that was chosen in the diagram. */
function codeView(pre) {
  const lines = [...pre.querySelectorAll('.line')];
  // The first and last line of each step, by where it starts in its file. In plain code by the name of its function
  const placesOf = { flow: JSON.parse(pre.dataset.lines), plain: JSON.parse(pre.dataset.plainLines ?? '{}') };
  let places = placesOf.flow;
  const linesOf = (from) => (places[from] ? lines.slice(places[from][0], places[from][1] + 1) : []);
  // Scrolls the code, never the page
  const reveal = (line) => {
    if (!line || line.closest('details:not([open])')) return;
    const top = line.offsetTop;
    if (top < pre.scrollTop || top + 2 * line.offsetHeight > pre.scrollTop + pre.clientHeight)
      pre.scrollTop = top - pre.clientHeight / 3;
  };
  let shown = '';
  let active;
  // Lines that come or go move the others
  pre.addEventListener('transitionend', ({ propertyName }) => propertyName === 'grid-template-rows' && reveal(active));
  return {
    use(way) {
      places = placesOf[way];
    },
    /** `standing` tells how steps stand, by where they start. */
    show(standing) {
      const next = JSON.stringify([...standing]);
      if (next === shown) return;
      shown = next;
      for (const line of lines) delete line.dataset.now;
      for (const [from, how] of standing) for (const line of linesOf(from)) line.dataset.now = how;
      const [from] = [...standing].findLast(([, how]) => how === 'running' || how === 'undoing') ?? []; // the innermost step started last
      active = linesOf(from)[0];
      reveal(active);
    },
    /** After the code got more or less room. */
    reveal: () => reveal(active),
    choose(from) {
      const chosen = linesOf(from);
      for (const line of lines) line.classList.toggle('picked', chosen.includes(line));
      reveal(chosen[0]);
    },
  };
}

/** How each step of plain code stands after `t` ms, by the name of its function. Only the calls to the services are known. */
function plainStandingAt(calls, t) {
  const standing = new Map();
  for (const { step, from, to, end } of calls) {
    if (!step || from > t) continue;
    if (t < to) standing.set(step, 'running');
    else if (end === 'failed') standing.set(step, standing.get(step) ?? 'failed');
  }
  return standing;
}

/**
 * `cases` are `{ title, flow?, run }`. `run` is a recorded run, or what `play` needs to make one. `choices` are the ways each lane
 * can behave, for a demo that runs in the browser: `{ lane: [[value, text]] }`.
 * A run is `{ events, log, outcome, calls? }`. Its timeline is made from the events if it has no `calls`.
 * A box with a switch for it also runs each case in plain code, without flow-wing: `play` gets `{ plain }` too.
 */
export function demo(box, { flows, cases, play = (run) => run, choices }) {
  const part = (name) => box.querySelector(`.${name}`);
  const [buttons, select, timeline] = ['case-buttons', 'case-select', 'timeline'].map(part);
  const showView = connectSwitch(box, part('views'));
  const showTab = connectSwitch(box, part('tabs'));
  const showFile = connectFiles(box);
  const code = codeView(box.querySelector('[data-lines]'));
  const turn = part('turn');
  const picture = flowView(part('flow-picture'), {
    onChoose(from) {
      code.choose(from);
      if (from === undefined) return;
      showTab('code');
      showFile(part('files')?.dataset.main);
      if (part('watch').matches('.fills-page')) return; // the code is behind it
      part('read').scrollIntoView({
        block: 'nearest',
        behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth',
      });
    },
    onLayout() {
      const across = picture.isAcross();
      turn.dataset.to = across ? 'down' : 'across';
      turn.title = turn.ariaLabel = across ? 'Show vertically' : 'Show horizontally';
    },
  });

  part('read').addEventListener('toggle', code.reveal);

  // A horizontal picture gets the whole width, with the code below it
  turn.addEventListener('click', () => {
    const across = !picture.isAcross();
    box.classList.toggle('spread', across);
    picture.turn(across);
  });

  new ResizeObserver(
    ([
      {
        borderBoxSize: [{ blockSize }],
      },
    ]) => box.style.setProperty('--beside', `${blockSize}px`),
  ).observe(part('pane-in'));

  let current = { events: [], steps: new Map(), slow: 1 };
  let started = 0; // the last run that was asked for
  let plain = false;
  let playing; // what `show` got last, to run it again in the other version of the code
  const controls = player({
    host: box,
    bar: part('controls'),
    slow: () => current.slow,
    name: box.querySelector('.demo-title').textContent,
    seenIn: [part('pane-in'), part('read')],
    moments: () =>
      (current.plain
        ? current.calls.flatMap(({ from, to }) => [from, to]).sort((a, b) => a - b)
        : current.events.map(({ t }) => t)
      ).map((t) => t * current.slow),
    onSeek: (now) => {
      const at = now / current.slow;
      if (!current.plain) picture.at(at);
      tellOutcome(now);
      code.show(current.plain ? plainStandingAt(current.calls, at) : standingAt(current.events, at, current.steps));
    },
  });

  /** Screen readers hear how the run ended once it has: a line that isn't shown yet is hidden from them too. */
  function tellOutcome(now) {
    const lines = [...part('outcome').children];
    const shown = lines.filter((line) => Number(line.dataset.at) <= now);
    for (const line of lines) line.ariaHidden = shown.includes(line) ? null : 'true';
    const told = shown.length === lines.length ? lines.map(({ textContent }) => textContent).join('. ') : '';
    const status = box.querySelector('[role=status]');
    if (status.textContent !== told) status.textContent = told;
  }

  buttons.innerHTML = cases
    .map(({ title }, index) => `<button type="button" data-case="${index}">${title}</button>`)
    .join('');
  select.innerHTML = cases.map(({ title }, index) => `<option value="${index}">${title}</option>`).join('');
  if (cases.length === 1) part('cases').hidden = true;
  if (choices) select.insertAdjacentHTML('beforeend', '<option value="-1" hidden>Your own</option>');

  /** How a service behaves. */
  const choiceOf = (row, chosen = '') => {
    if (!choices?.[row]) return '';
    const icon = { '': fine, slow: slowly }[chosen] ?? trouble;
    const options = choices[row]
      .map(([value, text]) => `<option value="${value}"${value === chosen ? ' selected' : ''}>${text}</option>`)
      .join('');
    const [, text] = choices[row].find(([value]) => value === chosen);
    return `<span class="choice${chosen ? ' trouble' : ''}" title="${row}: ${text}">${icon}<select aria-label="${row}" data-lane="${row}">${options}</select>${open}</span>`;
  };
  const laneOf = (row, chosen, calls, total, slow) => {
    return `<div class="lane"><span class="name">${row}</span>${choiceOf(row, chosen)}
      <div class="track">${marks(
        calls.filter((call) => call.row === row),
        total,
        slow,
      )}</div></div>`;
  };

  async function show({ flow: name, run: wanted }, chosen) {
    const mine = ++started;
    playing = [{ flow: name, run: wanted }, chosen];
    for (const button of buttons.children) button.setAttribute('aria-pressed', Number(button.dataset.case) === chosen);
    select.value = chosen;
    controls.stop(); // the run before this one
    const run = await play(wanted, { plain });
    if (mine !== started) return; // something else was chosen meanwhile
    const flow = flows.find((one) => one.name === name) ?? flows[0];
    const calls = run.calls ?? callsOf(run.events, flow);
    const total =
      Math.max(...run.events.map(({ t }) => t), ...calls.map(({ to }) => to), ...run.outcome.map(({ at }) => at)) *
      1.02;
    const slow = slowdown(total);
    current = { events: run.events, steps: stepsOf(flow), slow, plain, calls };

    const focused = timeline.contains(document.activeElement) && document.activeElement.dataset.lane;
    const rows = choices ? Object.keys(choices) : [...new Set(calls.map(({ row }) => row))];
    timeline.innerHTML = `${rows.map((row) => laneOf(row, wanted[row], calls, total, slow)).join('')}<div class="lane axis-lane"><div class="axis">${axis(total)}</div></div>`;
    part('all-well')?.classList.toggle('needless', !Object.values(wanted).some(Boolean));
    if (focused) timeline.querySelector(`[data-lane="${focused}"]`).focus({ preventScroll: true });
    timeline.onchange = ({ target }) => {
      const run = { ...wanted, [target.dataset.lane]: target.value };
      const same = cases.findIndex((one) =>
        Object.keys(choices).every((lane) => (one.run[lane] ?? '') === (run[lane] ?? '')),
      );
      show({ flow: name, run }, same);
    };

    part('log').innerHTML = logLines(
      part('log').dataset.command,
      run.log.map(({ at, ...line }) => ({ ...line, at: Math.round(at * slow) })),
    );
    if (run.log.length === 0)
      part('log').insertAdjacentHTML('beforeend', '\n<span class="silent">This code logs nothing.</span>');
    part('outcome').innerHTML = run.outcome
      .map(
        ({ at }) =>
          `<div class="late" data-at="${Math.round(at * slow)}" style="--t:${Math.round(at * slow)}ms"></div>`,
      )
      .join('');
    run.outcome.forEach(({ text }, index) => {
      part('outcome').children[index].textContent = text;
    });
    if (part('saved')) part('saved').querySelector('ol').innerHTML = savedRows(run.saved, slow);
    box.style.setProperty('--all', total * slow);
    code.choose(undefined);
    if (!plain) picture.show(flow, run.events);
    controls.start();
  }

  part('ways')?.addEventListener(
    'click',
    ({
      target: {
        dataset: { way },
      },
    }) => {
      if (!way || (way === 'plain') === plain) return;
      plain = way === 'plain';
      for (const button of part('ways').querySelectorAll('button'))
        button.setAttribute('aria-pressed', button.dataset.way === way);
      box.dataset.way = way;
      code.use(way);
      // Only flow-wing knows enough to draw the flow
      part('views').querySelector('[data-shows=diagram]').hidden = plain;
      if (plain) showView('timeline');
      show(...playing);
    },
  );

  // From any mix of choices to the case where nothing goes wrong. The cases may be out of sight on a phone
  part('all-well')?.addEventListener('click', () => {
    part('controls').querySelector('[data-act=play]').focus({ preventScroll: true }); // this button goes away
    choose(cases.findIndex(({ run }) => Object.keys(run).length === 0));
  });

  // The lines that only this version has are marked, until somebody wants to see plain code
  part('marking')?.addEventListener('click', ({ currentTarget }) => {
    currentTarget.setAttribute('aria-pressed', !box.classList.toggle('unmarked'));
  });

  const choose = (index) => show(cases[index], index);
  buttons.addEventListener('click', ({ target }) => target.dataset.case && choose(Number(target.dataset.case)));
  select.addEventListener('change', () => choose(Number(select.value)));
  choose(0);
  return {
    showFile: (name) => showFile(name) && showTab('code'),
    cases: cases.map(({ title }) => title),
    choose: (title) => choose(cases.findIndex((one) => one.title === title)),
  };
}
