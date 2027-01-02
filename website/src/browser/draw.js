// Draws a flow that `read.ts` has read, as SVG text. Runs in a browser and in Node, and needs nothing else.
// Every step has a rank (its place in time) and a track (its place beside the others). `down` swaps the two.
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
const BOX = 156,
  PAD = 12,
  CHANNEL = 18;

/** Breaks a text into lines, between words or the humps of a camelCase name. */
export function wrap(text, max, most = 9) {
  const lines = [''];
  for (const word of String(text).split(/(?<=\s)|(?<=[a-z\d_.>(,])(?=[A-Z])|(?<=[.,(])/)) {
    if (lines.at(-1) && (lines.at(-1) + word).trimEnd().length > max) lines.push('');
    lines[lines.length - 1] += word;
  }
  const out = lines
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => (l.length > max + 3 ? `${l.slice(0, max + 1)}…` : l));
  return out.length > most ? [...out.slice(0, most - 1), `${out[most - 1].slice(0, max - 1)}…`] : out;
}
export const optionWords = ({ timeout, tries } = {}) =>
  tries && timeout ? `${tries}, ${timeout} each` : tries ? `up to ${tries}` : timeout ? `${timeout} at most` : '';
export const countSteps = (nodes = []) =>
  nodes.reduce(
    (n, x) =>
      n +
      (x.type === 'step'
        ? x.body?.length
          ? countSteps(x.body)
          : 1
        : x.ways
          ? x.ways.reduce((m, w) => m + countSteps(w.body), 0)
          : x.body
            ? countSteps(x.body)
            : 0),
    0,
  );

// ---- What happened in a run ----

/** The state of every step after the first `count` events of a run. */
export function stateOf(events, count = events.length) {
  const state = new Map();
  const at = (k) =>
    state.get(k) ??
    state
      .set(k, {
        started: 0,
        ok: 0,
        failed: 0,
        handled: 0,
        stopped: 0,
        tries: 0,
        ms: 0,
        why: '',
        cut: false,
        saved: false,
      })
      .get(k);
  for (const e of events.slice(0, count)) {
    if (e.on === 'restart') continue;
    if (e.on === 'crash') {
      // whatever was running is gone
      for (const s of state.values()) {
        const ended = s.ok + s.failed + s.stopped;
        if (s.started > ended) {
          s.started = ended;
          s.cut = true;
        }
      }
      continue;
    }
    const s = at(e.key);
    if (e.on === 'start') {
      s.started++;
      s.cut = false;
    }
    if (e.on === 'saved') s.saved = true;
    if (e.on === 'retry') {
      s.tries++;
      s.why = e.why;
    }
    if (e.on === 'end') {
      s[e.ok ? 'ok' : e.stopped ? 'stopped' : 'failed']++;
      if (e.handled) s.handled++;
      if (!e.ok) s.why = e.why;
      s.ms = Math.max(s.ms, e.ms);
    }
  }
  return state;
}
function look(node, state) {
  const s = state.get(node.key);
  // `each` ran, but there was nothing in its list
  if (!s && node.each && state.get(node.key.replace(/>\[\]$/, ''))?.ok) return { kind: 'skipped', text: 'no items' };
  if (!s) return undefined;
  const ended = s.ok + s.failed + s.stopped;
  if (s.cut) return { kind: 'failed', text: 'cut off' };
  const undo = node.undo && state.get(node.undo.key);
  const ms = s.ms >= 1 ? `, ${Math.round(s.ms)} ms` : '';
  const many = s.started > 1;
  const parts = many
    ? [
        s.ok && `${s.ok} done`,
        s.failed && `${s.failed} failed`,
        s.stopped && `${s.stopped} stopped`,
        ended < s.started && `${s.started - ended} running`,
      ]
        .filter(Boolean)
        .join(', ')
    : ended === 0
      ? s.tries
        ? `trying again: ${s.why}`
        : 'running'
      : s.ok
        ? `done${ms}`
        : s.stopped
          ? `stopped: ${s.why}`
          : `failed: ${s.why}`;
  const tries = s.tries && ended === s.started && !many ? `, try ${s.tries + 1}` : '';
  const undone = undo?.ok ? ', then undone' : undo?.failed ? ', undo failed' : undo?.started ? ', undoing' : '';
  const kind = undo?.failed
    ? 'failed'
    : undo?.ok
      ? 'undone'
      : ended < s.started
        ? 'running'
        : s.failed + s.stopped > s.handled || (!s.ok && ended)
          ? 'failed'
          : 'done';
  return { kind, text: parts + tries + (s.saved ? ', saved' : '') + undone };
}

// ---- Where everything goes ----

/**
 * A block is a part of the picture. Its cells sit on tracks of its own (`z: 0`) or on those of the flows inside (`z: 1`), which
 * get a panel beside it.
 */
function build(flow, { open, state }) {
  let ids = 0;
  const cell = (kind, more) => ({ id: ids++, kind, rank: 0, z: 0, t: 0, ...more });
  const single = (c, ends) => ({
    ranks: 1,
    own: 1,
    sub: 0,
    cells: [c],
    panels: [],
    edges: [],
    asks: [],
    entries: [{ cell: c }],
    exits: ends === 'fails' ? [] : [{ cell: c }],
    returns: [],
  });
  const shift = (b, rank, own, sub) => {
    for (const c of [...b.cells, ...b.panels]) {
      c.rank += rank;
      c.t += c.z ? sub : own;
    }
    return b;
  };
  const merge = (blocks) => ({
    cells: blocks.flatMap((b) => b.cells),
    panels: blocks.flatMap((b) => b.panels),
    edges: blocks.flatMap((b) => b.edges),
    asks: blocks.flatMap((b) => b.asks),
    returns: blocks.flatMap((b) => b.returns),
    undos: blocks.flatMap((b) => b.undos ?? []),
  });
  const link = (exits, entries) =>
    exits.flatMap((a) => entries.map((b) => ({ from: a.cell, to: b.cell, label: b.label ?? '', failed: a.failed })));

  function sequence(nodes) {
    const blocks = nodes.map(block).filter(Boolean);
    if (!blocks.length) return undefined;
    let rank = 0,
      last;
    const edges = [];
    for (const b of blocks) {
      shift(b, rank, 0, 0);
      rank += b.ranks;
      if (last) edges.push(...link(last.exits, b.entries));
      last = b;
    }
    const all = merge(blocks);
    return {
      ...all,
      edges: [...all.edges, ...edges],
      ranks: rank,
      own: Math.max(...blocks.map((b) => b.own)),
      sub: Math.max(...blocks.map((b) => b.sub)),
      entries: blocks[0].entries,
      exits: last.exits,
    };
  }

  function ways(head, node) {
    const made = node.ways.map((w) => {
      const empty = !w.body.some((x) => x.type !== 'end' || x.how === 'fails');
      const b = empty ? single(cell('pass', {})) : sequence(w.body);
      if (empty && w.ends === 'returns') {
        b.returns = b.exits;
        b.exits = [];
      }
      b.entries = b.entries.map((e, i) => ({
        ...e,
        label: w.label && i === 0 ? (e.label ? `${w.label}, ${e.label}` : w.label) : e.label,
      }));
      b.empty = empty;
      return b;
    });
    let own = 0,
      sub = 0;
    for (const b of made) {
      shift(b, 1, own, sub);
      own += b.own;
      sub += b.sub;
    }
    const all = merge(made);
    const edges = made.flatMap((b) => link([{ cell: head }], b.entries));
    return {
      ...all,
      cells: [head, ...all.cells],
      edges: [...all.edges, ...edges],
      ranks: 1 + Math.max(...made.map((b) => b.ranks)),
      own: Math.max(1, own),
      sub,
      entries: [{ cell: head }],
      exits: made.flatMap((b) => b.exits),
      asks:
        node.type === 'choice'
          ? [...all.asks, { head, ways: made.map((b) => ({ cells: b.cells, pass: b.empty && b.cells[0] })) }]
          : all.asks,
    };
  }

  /** Puts a flow into a panel beside the flow that calls it. */
  function panel(b, title, notes, key, kind, node) {
    if (!b.own && b.panels.length) {
      // it only calls one other flow, so they share a panel
      const inner = b.panels.find((p) => !p.inside);
      if (inner) {
        inner.title = `${title} › ${inner.title}`;
        inner.notes = [...notes, ...inner.notes];
        return b;
      }
    }
    const own = Math.max(1, b.own);
    for (const c of [...b.cells, ...b.panels]) {
      c.t += c.z ? own : 0;
      c.z = 1;
    }
    for (const p of b.panels) p.inside = true;
    b.panels.push({ rank: 0, ranks: b.ranks, z: 1, t: 0, tracks: own, title, notes, key, kind, node });
    return { ...b, own: 0, sub: own + b.sub, exits: [...b.exits, ...b.returns], returns: [] };
  }

  function block(n) {
    if (n.type === 'step') {
      const undoOpen = n.undo?.body?.length && open(n.undo.key);
      const notes = [
        n.each,
        optionWords(n.options),
        ...(n.undo && !undoOpen ? [`undo: ${n.undo.name}`] : []),
        n.handled === 'all' ? 'may fail' : n.handled ? 'some failures are handled' : '',
        ...n.marks,
      ].filter(Boolean);
      const inside = n.body?.length && open(n.key) && sequence(n.body);
      if (!inside)
        return single(
          cell('step', {
            node: n,
            title: n.name,
            notes: n.body?.length
              ? [...notes, `${countSteps(n.body)} ${countSteps(n.body) === 1 ? 'step' : 'steps'} inside`]
              : notes,
            more: !!n.body?.length,
          }),
        );
      const b = panel(inside, n.name, notes, n.key, 'flow', n);
      const undo = undoOpen && sequence(n.undo.body);
      if (!undo) return n.handled ? { ...b, exits: [...b.exits, ...(b.undos ?? [])], undos: [] } : b;
      const u = panel(undo, n.undo.name, [`if ${n.name} or a later step fails`], n.undo.key, 'undo', n.undo);
      shift(u, 0, 0, b.sub);
      const undos = [...(b.undos ?? []), ...u.exits.map((e) => ({ ...e, failed: true }))]; // where the code goes on if a failure is handled
      return {
        ...merge([b, u]),
        returns: [],
        undos: n.handled ? [] : undos,
        ranks: Math.max(b.ranks, u.ranks),
        own: 0,
        sub: b.sub + u.sub,
        entries: b.entries,
        exits: [...b.exits, ...(n.handled ? undos : [])],
      };
    }
    if (n.type === 'together') return ways(cell('fork', { title: n.label }), n);
    if (n.type === 'choice') return ways(cell('ask', { title: n.question, node: n }), n);
    if (n.type === 'loop') {
      const b = sequence(n.body);
      if (!b) return undefined;
      for (const c of b.cells) c.repeats = true;
      if (b.own)
        b.panels.push({
          rank: 0,
          ranks: b.ranks,
          z: 0,
          t: 0,
          tracks: b.own,
          title: '',
          notes: [n.label],
          kind: 'loop',
        });
      else b.panels.filter((p) => !p.inside).forEach((p) => p.notes.unshift(n.label));
      return b;
    }
    if (n.type === 'inline') {
      const b = sequence(n.body);
      return b && { ...b, exits: [...b.exits, ...b.returns], returns: [] };
    }
    if (n.type === 'gap') return single(cell('gap', { title: n.text, node: n }));
    if (n.type === 'end' && n.how === 'fails')
      return single(cell('fail', { title: n.text ? `fails: ${n.text}` : 'fails', node: n }), 'fails');
    return undefined;
  }

  const body = sequence(flow.body);
  if (!body) return undefined;
  const end = cell('done', {});
  const all = panel(body, flow.name, [], undefined, 'root');
  end.rank = all.ranks;
  end.z = 1;
  const before = [...all.exits];
  end.t = before.length ? Math.min(...before.map((e) => e.cell.t)) : 0;
  const rootPanel = all.panels.find((p) => p.kind === 'root');
  if (rootPanel) {
    rootPanel.ranks++;
    end.t = rootPanel.t;
  }
  all.cells.push(end);
  all.edges.push(...link(before, [{ cell: end }]));
  all.ranks++;
  if (state) reach(all, state, flow);
  return all;
}

/** Works out which questions and lines a run went through. It only tells about steps, so sometimes there is no way to know. */
function reach(all, state, flow) {
  const root = state.get(`>${flow.name}`);
  for (const c of all.cells) {
    if (c.kind === 'step') {
      c.look = look(c.node, state);
      c.on = !!c.look;
    }
    if (c.kind === 'done') c.on = !!root?.ok;
    if (c.kind === 'fail') c.on = [...state.values()].some((s) => s.why && c.title === `fails: ${s.why}`);
  }
  const next = (c) => all.edges.filter((e) => e.from === c).map((e) => e.to);
  const before = (c) => all.edges.filter((e) => e.to === c && !e.failed).map((e) => e.from);
  const first = new Set(all.cells.filter((c) => !all.edges.some((e) => e.to === c)));
  const passed = (c) =>
    c.kind === 'step' && c.on ? c.look.kind !== 'running' : c.kind === 'step' ? c.repeats && arrived(c) : arrived(c);
  /** Whether the run got as far as this cell, going over loops that had nothing to do. */
  const arrived = (c) => first.has(c) || before(c).some(passed);
  for (let again = true; again;) {
    again = false;
    const set = (c) => {
      if (!c.on) {
        c.on = true;
        again = true;
      }
    };
    for (const c of all.cells)
      if (c.kind === 'fork' || c.kind === 'ask') if (next(c).some((x) => x.on) && arrived(c)) set(c);
    for (const c of all.cells)
      if (c.repeats && !c.on && c.kind === 'step' && arrived(c) && next(c).some((x) => x.on)) {
        c.look = { kind: 'skipped', text: 'not needed' };
        set(c);
      }
    for (const a of all.asks) {
      if (!arrived(a.head) || a.ways.some((w) => !w.pass && w.cells.some((c) => c.on))) continue;
      const taken = a.ways.filter((w) => w.pass && next(w.pass).some((x) => x.on));
      if (taken.length === 1) {
        set(taken[0].pass);
        set(a.head);
      }
      if (taken.length > 1) {
        set(a.head);
        all.unsure = true;
        for (const w of taken) w.pass.maybe = true;
      }
    }
  }
}

/** Gives the SVG, its size, and whether the run left something open. */
export function draw(flow, { down = false, open = () => true, state, selected, room = new Map(), id = '' } = {}) {
  const all = build(flow, { open, state });
  if (!all) return undefined;
  const text = (lines, size) => lines.length * size;
  for (const c of all.cells) {
    if (c.kind === 'step') {
      c.name = wrap(c.title, 18);
      c.lines = c.notes.flatMap((n) => wrap(n, 23));
      c.status = state ? wrap(c.look?.text ?? '', 22, 3) : [];
      c.w = BOX;
      c.h =
        20 +
        text(c.name, 18) +
        text(c.lines, 16) +
        (state ? Math.max(1, c.status.length, room.get(c.node.key) ?? 0) * 16 + 3 : 0);
    } else if (c.kind === 'ask') {
      c.name = wrap(c.title, 19, 4);
      c.w = BOX;
      c.h = 22 + text(c.name, 16);
    } else if (c.kind === 'fork') {
      c.name = wrap(c.title, down ? 40 : 11, 5);
      c.w = Math.max(...c.name.map((l) => l.length)) * 6.9 + 18;
      c.h = 12 + text(c.name, 16);
    } else if (c.kind === 'fail' || c.kind === 'gap') {
      c.name = wrap(c.title, 20, 4);
      c.w = BOX;
      c.h = 16 + text(c.name, 16);
    } else if (c.kind === 'done') {
      c.w = c.h = 14;
    } else {
      c.w = down ? 30 : 10;
      c.h = 10;
    }
  }
  const main = down ? 'h' : 'w',
    cross = down ? 'w' : 'h';
  const ranks = all.ranks,
    tracks = Math.max(1, all.sub);
  const size = Array(ranks).fill(0),
    gap = Array(ranks).fill(34),
    lead = Array(ranks).fill(0);
  const wide = Array(tracks).fill(down ? 40 : 30),
    above = Array(tracks).fill(0);
  for (const c of all.cells) {
    size[c.rank] = Math.max(size[c.rank], c[main]);
    wide[c.t] = Math.max(wide[c.t], c[cross] + (c.kind === 'fork' && down ? -40 : 0));
  }
  const labels = all.edges.filter((e) => e.label);
  for (const e of labels) {
    e.lines = wrap(e.label, down ? 20 : 18, 4);
    const need = down ? text(e.lines, 15) + 16 : Math.max(...e.lines.map((l) => l.length)) * 6.7 + 12;
    gap[e.to.rank] = Math.max(gap[e.to.rank], CHANNEL + need + PAD);
    if (!down) e.to.labelRoom = text(e.lines, 15);
  }
  // A label sits on its line, so its track has to be high enough
  if (!down) for (const c of all.cells) if (c.labelRoom) wide[c.t] = Math.max(wide[c.t], c.labelRoom * 2 + 6);
  // Titles of panels
  const trackSpace = down ? 14 : 20;
  for (const p of all.panels) {
    const room = down
      ? p.tracks * (BOX + trackSpace) - 8
      : Math.max(
          BOX,
          size.slice(p.rank, p.rank + p.ranks).reduce((a, b) => a + b, 0) +
            gap.slice(p.rank + 1, p.rank + p.ranks).reduce((a, b) => a + b, 0),
        );
    p.name = p.title ? wrap(p.title, Math.floor(room / 8.4)) : [];
    p.lines = wrap(p.notes.join(', '), Math.floor(room / 6.7));
    p.top = text(p.name, 18) + text(p.lines, 16) + 8;
  }
  const loops = all.panels.filter((p) => p.kind === 'loop');
  for (const p of all.panels) {
    p.extra =
      p.kind === 'loop'
        ? 0
        : Math.max(
            0,
            ...loops
              .filter((l) =>
                down
                  ? l.rank === p.rank && l.t >= p.t && l.t < p.t + p.tracks
                  : l.t === p.t && l.rank >= p.rank && l.rank < p.rank + p.ranks,
              )
              .map((l) => l.top + 4),
          );
    if (down) lead[p.rank] = Math.max(lead[p.rank], p.top + p.extra);
    else above[p.t] = Math.max(above[p.t], p.top + p.extra);
  }
  gap[0] = PAD + 2;
  const along = [],
    beside = [];
  let at = 0;
  for (let r = 0; r < ranks; r++) {
    at += gap[r] + lead[r];
    along[r] = at;
    at += size[r];
  }
  const length = at + PAD + 2;
  at = 2;
  for (let t = 0; t < tracks; t++) {
    at += trackSpace / 2 + (t && !down && above[t] ? 8 : 0) + above[t];
    beside[t] = at;
    at += wide[t] + trackSpace / 2;
  }
  const breadth = at + 4;

  for (const c of all.cells) {
    c.m = along[c.rank] + (down ? 0 : (size[c.rank] - c[main]) / 2);
    c.c = beside[c.t] + wide[c.t] / 2;
    c.x = down ? c.c - c.w / 2 : c.m;
    c.y = down ? c.m : c.c - c.h / 2;
  }
  const forkWide = down ? Math.max(0, ...all.cells.filter((c) => c.kind === 'fork').map((c) => 4 - c.x)) : 0;
  const point = (m, c) => (down ? `${r1(c)} ${r1(m)}` : `${r1(m)} ${r1(c)}`);
  const r1 = (n) => Math.round(n * 10) / 10;
  const out = [];
  const tone = (on, maybe) => (state ? (on ? 'on' : maybe ? 'maybe' : 'off') : '');

  for (const p of [...all.panels].sort((a, b) => (a.kind === 'loop') - (b.kind === 'loop'))) {
    const m0 = along[p.rank] - PAD - (down ? p.top + p.extra : 0),
      m1 = along[p.rank + p.ranks - 1] + size[p.rank + p.ranks - 1] + PAD;
    const inset = p.kind === 'loop' ? 5 : 2;
    const c0 = beside[p.t] - trackSpace / 2 + inset - (down ? 0 : p.top + p.extra),
      lastT = p.t + p.tracks - 1,
      c1 = beside[lastT] + wide[lastT] + trackSpace / 2 - inset;
    const [x, y, w, h] = down ? [c0, m0, c1 - c0, m1 - m0] : [m0, c0, m1 - m0, c1 - c0];
    const run = p.key && state ? state.get(p.key) : undefined;
    const middle = down && p.tracks === 1;
    const tx = middle ? x + w / 2 : x + PAD;
    let ty = y + 19;
    const line = (l, c, s) => {
      const t = `<text class="${c}" x="${r1(tx)}" y="${r1(ty)}"${middle ? ' text-anchor="middle"' : ''}>${esc(l)}</text>`;
      ty += s;
      return t;
    };
    p.svg = `<g class="title"${p.key ? ` data-close="${esc(p.key)}" tabindex="0" role="button" aria-label="Close ${esc(p.title)}"` : ''}>${down ? `<rect class="behind" x="${r1(x + 4)}" y="${r1(y + 5)}" width="${r1(middle ? w - 8 : Math.min(w - 8, Math.max(0, ...p.name.map((l) => l.length * 8.6), ...p.lines.map((l) => l.length * 6.8)) + 16))}" height="${r1(p.top)}"/>` : ''}${p.name.map((l) => line(l, 'step-name', 18)).join('')}${p.lines.map((l) => line(l, 'fact', 16)).join('')}</g>`;
    out.push(
      `<rect class="panel ${p.kind} ${p.key && state ? (run ? 'on' : 'off') : ''}" x="${r1(x)}" y="${r1(y)}" width="${r1(w)}" height="${r1(h)}" rx="10"/>`,
    );
  }
  const lines = { off: [], on: [] };
  for (const e of all.edges) {
    const a = e.from,
      b = e.to;
    const start = a.kind === 'pass' ? a.m + a[main] / 2 : a.m + a[main];
    const stop = b.kind === 'pass' ? b.m + b[main] / 2 : b.m - 1;
    const channel = along[b.rank] - lead[b.rank] - gap[b.rank] + CHANNEL;
    const turn = Math.min(8, Math.abs(a.c - b.c) / 2),
      way = Math.sign(b.c - a.c);
    const d =
      turn < 0.5
        ? `M${point(start, a.c)}L${point(stop, b.c)}`
        : `M${point(start, a.c)}L${point(channel - turn, a.c)}Q${point(channel, a.c)} ${point(channel, a.c + way * turn)}L${point(channel, b.c - way * turn)}Q${point(channel, b.c)} ${point(channel + turn, b.c)}L${point(stop, b.c)}`;
    const on = a.on && b.on,
      failed = e.failed || (on && a.look?.kind === 'failed');
    lines[on ? 'on' : 'off'].push(
      `<path class="line ${failed ? 'failed-way ' : ''}${tone(on, (a.on || a.maybe) && (b.on || b.maybe))}" d="${d}"${b.kind === 'pass' ? '' : ` marker-end="url(#${on && state ? (failed ? 'tip-failed' : 'tip-on') : 'tip'}${id})"`}/>`,
    );
    if (e.lines) {
      const mine = e.lines.map((l, i) =>
        down
          ? `<text class="label ${tone(on, b.maybe)}" x="${r1(b.c)}" y="${r1(channel + 20 + i * 15)}" text-anchor="middle">${esc(l)}</text>`
          : `<text class="label ${tone(on, b.maybe)}" x="${r1(channel + 9)}" y="${r1(b.c - 7 - (e.lines.length - 1 - i) * 15)}">${esc(l)}</text>`,
      );
      lines.labels = [...(lines.labels ?? []), ...mine];
    }
  }
  out.push(...lines.off, ...lines.on, ...(lines.labels ?? []), ...all.panels.map((p) => p.svg));
  for (const c of all.cells) {
    const mid = r1(c.x + c.w / 2);
    if (c.kind === 'pass') continue;
    if (c.kind === 'done') {
      out.push(`<circle class="done-dot ${tone(c.on)}" cx="${mid}" cy="${r1(c.y + 7)}" r="6"/>`);
      continue;
    }
    let y = c.y + (c.kind === 'step' ? 24 : c.kind === 'ask' ? 22 : c.kind === 'fork' ? 17 : 20);
    const say = (l, k, s) => {
      const t = `<text class="${k}" x="${mid}" y="${r1(y)}" text-anchor="middle">${esc(l)}</text>`;
      y += s;
      return t;
    };
    const kind = c.look?.kind ?? '';
    const [x, yy, w, h] = [c.x, c.y, c.w, c.h].map(r1);
    const shape =
      c.kind === 'ask'
        ? `<path class="shape" d="M${r1(x + 12)} ${yy}H${r1(x + w - 12)}L${r1(x + w)} ${r1(yy + h / 2)}L${r1(x + w - 12)} ${r1(yy + h)}H${r1(x + 12)}L${x} ${r1(yy + h / 2)}Z"/>`
        : `${c.node?.each ? `<rect class="shape" x="${r1(x + 5)}" y="${r1(yy + 5)}" width="${w}" height="${h}" rx="8"/>` : ''}<rect class="shape" x="${x}" y="${yy}" width="${w}" height="${h}" rx="${c.kind === 'fork' ? r1(Math.min(h / 2, 14)) : 8}"/>`;
    const words =
      c.kind === 'step'
        ? [...c.name.map((l) => say(l, 'step-name', 18)), ...c.lines.map((l) => say(l, 'fact', 16))]
        : c.name.map((l) => say(l, c.kind === 'ask' ? 'question' : 'fact', 16));
    if (c.status?.length) {
      y += 3;
      words.push(...c.status.map((l) => say(l, 'status', 16)));
    }
    const act = c.more ? `data-open="${esc(c.node.key)}"` : '';
    const where = c.node?.place
      ? `data-key="${esc(c.node.key)}" data-from="${c.node.place.from}" data-to="${c.node.place.to}"`
      : '';
    out.push(
      `<g class="cell ${c.kind} ${tone(c.on, c.maybe)} ${kind} ${selected && c.node?.place?.from === selected ? 'selected' : ''}" ${act} ${where}${c.node ? ` tabindex="0" role="button" aria-label="${esc([c.title, ...(c.notes ?? []), c.look?.text].filter(Boolean).join(', '))}"` : ''}>${shape}${words.join('')}</g>`,
    );
  }
  const width = Math.ceil((down ? breadth : length) + forkWide),
    height = Math.ceil(down ? length : breadth);
  const tip = (name, c) =>
    `<marker id="${name}${id}" viewBox="0 0 8 8" refX="7" refY="4" markerUnits="userSpaceOnUse" markerWidth="9" markerHeight="9" orient="auto-start-reverse"><path class="${c}" d="M0 .5L7.5 4L0 7.5Z"/></marker>`;
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${-forkWide} 0 ${width} ${height}" width="${width}" height="${height}" role="group" aria-label="${esc(flow.name)}"><defs>${tip('tip', 'tip')}${tip('tip-on', 'tip on')}${tip('tip-failed', 'tip failed')}</defs>${out.join('')}</svg>`,
    width,
    height,
    unsure: !!all.unsure,
    rows: new Map(all.cells.filter((c) => c.status).map((c) => [c.node.key, c.status.length])),
  };
}
