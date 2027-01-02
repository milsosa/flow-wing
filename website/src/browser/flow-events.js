// What happens in a run: writes it down, and turns it into what a picture and a timeline show. Runs in the browser and in Node.

/** Hooks that write down each event of a run. `now` gives the time in ms since the start of what is shown. */
export function recordTo(write, now) {
  const base = ({ path, kind, id, idempotencyKey }) => ({ path, kind, id, call: idempotencyKey, t: now() });
  const why = ({ cause }) => String(cause?.message ?? cause);
  return {
    onStart: (step) => write({ on: 'start', ...base(step) }),
    onRetry: (step, { error, delay }) => write({ on: 'retry', ...base(step), why: why(error), delay }),
    onReplay: (step, { ok }) => write({ on: 'saved', ...base(step), ok }),
    onEnd: (step, result) =>
      write({
        on: 'end',
        ...base(step),
        ms: result.ms,
        ok: result.ok,
        ...(result.ok ? {} : { handled: result.handled, stopped: step.signal.aborted, why: why(result.error) }),
      }),
  };
}

/** Every step in the picture by its key: its name, the step it belongs to (an undo belongs to what it undoes), and its code. */
export function stepsOf(flow) {
  const inside = (nodes) =>
    nodes.flatMap((node) => {
      if (node.type !== 'step') return inside(node.ways ? node.ways.flatMap(({ body }) => body) : (node.body ?? []));
      const {
        key,
        name,
        undo,
        place: { from },
      } = node;
      return [
        ...(key.endsWith('>[]') ? [[key.slice(0, -3), { name: `The list for ${name}`, of: name, from }]] : []),
        [key, { name, of: name, from }],
        ...inside(node.body ?? []),
        ...(undo ? [[undo.key, { name: undo.name, of: name, from }], ...inside(undo.body ?? [])] : []),
      ];
    });
  return new Map([[`>${flow.name}`, { name: flow.name, of: flow.name }], ...inside(flow.body)]);
}

/**
 * Gives each event the key of its step in the picture. That key also holds where the step is called (`@line:column`). `at` is that
 * place, if it is known. Without it, a step is only found when the flow calls it in one place.
 */
export function placeEvents(events, flow) {
  const steps = stepsOf(flow);
  const placed = new Map(); // the key of each call
  const latest = new Map(); // the last key with a path, for what a call itself can't tell
  const find = ({ path, call, id, at }) => {
    const outer =
      placed.get(`${id} ${call.split(' > ').slice(0, -1).join(' > ')}`) ??
      latest.get(path.slice(0, -1).join('>')) ??
      '';
    const plain = `${outer}>${path.at(-1).replace(/\[\d+\]/, '[]')}`;
    const candidates = [...steps.keys()].filter(
      (key) => key === plain || (key.startsWith(`${plain}@`) && !key.slice(plain.length + 1).includes('>')),
    );
    const key =
      candidates.find((one) => one === `${plain}@${at}`) ?? (candidates.length === 1 ? candidates[0] : undefined);
    if (!key) throw new Error(`The picture of ${flow.name} has no place for ${path.join(' > ')}`);
    return key;
  };
  return events.map((event) => {
    if (!event.path) return event; // about the server, not about a step
    const { path, call, id, at, ...rest } = event;
    const own = `${id} ${call}`;
    if (!placed.has(own)) {
      placed.set(own, find(event));
      latest.set(path.join('>'), placed.get(own));
    }
    const item = /\[(\d+)\]/.exec(path.at(-1))?.[1];
    return { ...rest, t: Math.round(event.t * 10) / 10, key: placed.get(own), ...(item && { item: Number(item) + 1 }) };
  });
}

const callOf = ({ key, item }) => `${key} ${item}`;

/**
 * How each step stands after `t` ms: `running`, `undoing`, `undone` or `failed`. A step that is done, or whose failure was handled,
 * isn't in it. An undo counts for the step that it undoes. What started last comes last. The keys tell where the code of a step starts.
 */
export function standingAt(events, t, steps) {
  const standing = new Map();
  const open = new Map();
  const set = (from, how) => {
    standing.delete(from);
    if (how) standing.set(from, how);
  };
  for (const event of events) {
    const { on, key, ok, handled } = event;
    if (event.t > t) break;
    if (on === 'crash') {
      for (const { from } of open.values()) set(from, 'failed');
      open.clear();
    }
    if (on !== 'start' && on !== 'end') continue;
    const { from } = steps.get(key);
    const undoes = key.includes('>undo ');
    if (on === 'start') {
      open.set(callOf(event), { from, undoes });
      set(from, undoes ? 'undoing' : 'running');
      continue;
    }
    open.delete(callOf(event));
    if ([...open.values()].some((call) => call.from === from && call.undoes === undoes)) continue; // another item of a list
    if (undoes) set(from, ok ? 'undone' : 'failed');
    else if (!['undoing', 'undone'].includes(standing.get(from))) set(from, ok || handled ? undefined : 'failed');
  }
  return standing;
}

const inShort = (why, stopped) =>
  /took longer/.test(why) ? 'too slow' : stopped ? 'stopped' : why.length > 24 ? 'fails' : why;

/** The calls of a run for a timeline: one for each try of each step that has no steps inside. */
export function callsOf(events, flow) {
  const steps = stepsOf(flow);
  const started = new Set(events.filter(({ on }) => on === 'start').map(({ key }) => key));
  const isOuter = (key) => [...started].some((other) => other.startsWith(`${key}>`));
  const calls = [];
  const open = new Map();
  const server = { row: 'The server', from: 0 };
  const close = (call, to, end, note) => calls.push({ ...call, from: Math.min(call.from, to), to, end, note });
  for (const event of events) {
    const { on, t, key, item, ok, why, stopped, delay } = event;
    if (on === 'crash') {
      close({ ...server, gap: 'down' }, t, 'stopped', 'killed');
      for (const call of open.values()) close(call, t, 'stopped', 'cut off');
      open.clear();
    } else if (on === 'restart') server.from = t;
    else if (!isOuter(key)) {
      const row = `${steps.get(key).of}${item ? ` ${item}` : ''}`;
      const call = open.get(callOf(event));
      if (on === 'start') open.set(callOf(event), { row, from: t });
      else if (on === 'saved') close({ row, from: t }, t, 'done', 'saved');
      else if (on === 'retry') {
        close(call, t, 'failed', inShort(why));
        open.set(callOf(event), { row, from: t + delay });
      } else {
        open.delete(callOf(event));
        const undoes = key.includes('>undo ');
        if (ok) close(call, t, undoes ? 'undone' : 'done', undoes ? 'undone' : 'done');
        else close(call, t, stopped ? 'stopped' : 'failed', inShort(why, stopped));
      }
    }
  }
  if (server.from > 0) close(server, events.at(-1).t, 'done', 'ends');
  return calls.sort((a, b) => a.from - b.from);
}
