import { AsyncLocalStorage } from 'node:async_hooks';
import type * as FlowWing from '../src/index.ts';

// What is measured. Most cases run 20 steps that do nothing, so all the time is what flow-wing adds.

const steps = 20;
const addOne = async (n: number) => n + 1;
const doNothing = () => {};

/** The same as a step with a timeout, tries, an undo and cancelling, written in one function. It is the fair comparison. */
async function byHand(run: AbortSignal) {
  const undos: (() => void)[] = [];
  let n = 0;
  for (let i = 0; i < steps; i++) {
    for (let failures = 1; ; failures++) {
      const stop = new AbortController();
      const cancel = () => stop.abort(run.reason);
      run.addEventListener('abort', cancel, { once: true });
      const timer = setTimeout(() => stop.abort(new Error('took too long')), 1000);
      try {
        const timedOut = new Promise<never>((_, reject) => {
          stop.signal.addEventListener('abort', () => reject(stop.signal.reason), { once: true });
        });
        n = await Promise.race([addOne(n), timedOut]);
        undos.push(doNothing);
        break;
      } catch (error) {
        if (failures === 3) {
          for (const undo of undos.reverse()) undo();
          throw error;
        }
      } finally {
        clearTimeout(timer);
        run.removeEventListener('abort', cancel);
      }
    }
  }
}

/** Plugins that do nothing but call the step, and the options that turn them on. */
function layeredPlugins(count: number): { plugins: FlowWing.Plugins; options: Record<string, true> } {
  const names = Array.from({ length: count }, (_, i) => `plugin${i}`);
  const passOn = <Out>(_: unknown, step: FlowWing.PluginStep<Out>) => step.execute();
  return {
    plugins: Object.fromEntries(names.map((name, priority) => [name, { priority, run: passOn, attempt: passOn }])),
    options: Object.fromEntries(names.map((name) => [name, true])),
  };
}

/** Hooks as a tracer has them. */
function tracingHooks(count: number): FlowWing.Hook[] {
  const spans = new AsyncLocalStorage<string>();
  const runInside: FlowWing.Hook['runInside'] = ({ name }, call) => spans.run(name, call);
  return Array.from({ length: count }, () => ({ onStart: doNothing, onEnd: doNothing, runInside }));
}

export interface Case {
  /** How many steps one call runs. */
  readonly steps: number;
  readonly call: () => Promise<unknown>;
}

/** Makes the cases with one version of flow-wing, so that two versions can be compared. */
export function casesOf({ createFlow, createRunner, each, flow, withUndo }: typeof FlowWing): Record<string, Case> {
  const timeout = { timeout: 1000 };
  const retry = { retry: { attempts: 3 } };
  const pass: FlowWing.Plugin<string> = { run: (_, step) => step.execute() };
  const addOneWithUndo = withUndo(addOne, doNothing);

  const makeFlowOf = (step: typeof addOneWithUndo, app: Parameters<typeof createFlow>[0] = {}) =>
    createFlow(app)('f', async (_, { run }) => {
      let n = 0;
      for (let i = 0; i < steps; i++) n = await run(step, n);
      return n;
    });
  const withPlugin = createFlow({ plugins: { pass } })('f', async (_, { run }) => {
    let n = 0;
    for (let i = 0; i < steps; i++) n = await run(addOne, n, { pass: 'on' });
    return n;
  });
  const withLayeredPlugins = (count: number) => {
    const { plugins, options } = layeredPlugins(count);
    return createFlow({ plugins })('f', async (_, { run }) => {
      let n = 0;
      for (let i = 0; i < steps; i++) n = await run(addOne, n, options);
      return n;
    });
  };
  const fiveHooks = tracingHooks(5);
  const depth = 100;
  const nested: FlowWing.Flow<number, unknown> = flow('nested', (left: number, { run }) =>
    left > 0 ? run(nested, left - 1) : left,
  );
  const runner = createRunner();
  const neverEnds = flow('neverEnds', () => new Promise(() => {}));
  let openRuns = 0;
  const watchRuns = async () => {
    // Not before this case, because they would slow down the others.
    while (openRuns < 1000) void runner.run(neverEnds, undefined, { id: `${openRuns++}` });
    for (let i = 0; i < steps; i++) runner.watch(`${i}`, {})?.();
  };
  const items = Array.from({ length: 10_000 }, (_, i) => i);
  const list = flow('list', (_, { run }) => run(each(addOne, { ...timeout, ...retry }), items));

  const withoutFlow = async () => {
    let n = 0;
    for (let i = 0; i < steps; i++) n = await addOne(n);
    return n;
  };
  const { signal } = new AbortController();
  return {
    'plain await': { steps, call: withoutFlow },
    'by hand: timeout, retry, undo, cancelling': { steps, call: () => byHand(signal) },
    'the same in a flow': { steps, call: makeFlowOf(addOneWithUndo, { ...timeout, ...retry }) },
    'a flow without options': { steps, call: makeFlowOf(addOne) },
    'with timeout': { steps, call: makeFlowOf(addOne, timeout) },
    'with retry': { steps, call: makeFlowOf(addOne, retry) },
    'with withUndo': { steps, call: makeFlowOf(addOneWithUndo) },
    'with hooks': {
      steps,
      call: () => makeFlowOf(addOne)(undefined, { hooks: { onStart: doNothing, onEnd: doNothing } }),
    },
    'with a plugin': { steps, call: withPlugin },
    'with 5 plugins around each step and each try': { steps, call: withLayeredPlugins(5) },
    'with 10 of them': { steps, call: withLayeredPlugins(10) },
    'with a journal': {
      steps,
      call: () => makeFlowOf(addOne)(undefined, { journal: { id: 'bench', record: (_, work) => work() } }),
    },
    'each over 10,000 items, with timeout and retry': { steps: items.length, call: list },
    '100 flows inside each other': { steps: depth, call: () => nested(depth) },
    'joining one of 1,000 open runs': { steps, call: watchRuns },
    // The last one, because Node.js slows down every promise once an `AsyncLocalStorage` is used.
    'with 5 hooks for tracing': { steps, call: () => makeFlowOf(addOne)(undefined, { hooks: fiveHooks }) },
  };
}

/** How many steps wait at the same time when memory is measured. */
export const waitingSteps = 500;

/** Each case starts that many steps, which end when `release` does. */
export function memoryCasesOf({ createFlow, each }: typeof FlowWing) {
  const waiting = (pluginCount: number, hookCount: number) => {
    const { plugins, options } = layeredPlugins(pluginCount);
    const hooks = tracingHooks(hookCount);
    const items = Array.from({ length: waitingSteps }, (_, i) => i);
    return (release: Promise<void>) =>
      createFlow({ plugins })('f', (_, { run }) =>
        run(
          each(() => release, options),
          items,
        ),
      )(undefined, { hooks });
  };
  return {
    'without options': waiting(0, 0),
    'with 10 hooks': waiting(0, 10),
    'with 5 plugins': waiting(5, 0),
    'with 10 plugins': waiting(10, 0),
  };
}
