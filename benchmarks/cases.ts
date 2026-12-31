// What is measured. Each case runs 20 steps that do nothing, so all the time is what flow-wing adds.
import type * as FlowWing from '../src/index.ts';

const steps = 20;
const work = async (n: number) => n + 1;
const nothing = () => {};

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
        const late = new Promise<never>((_, reject) => {
          stop.signal.addEventListener('abort', () => reject(stop.signal.reason), { once: true });
        });
        n = await Promise.race([work(n), late]);
        undos.push(nothing);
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

export interface Case {
  /** How many steps one call runs. */
  readonly steps: number;
  readonly call: () => Promise<unknown>;
}

/** Makes the cases with one version of flow-wing, so that two versions can be compared. */
export function casesOf({ createFlow, each, flow, withUndo }: typeof FlowWing): Record<string, Case> {
  const timeout = { timeout: 1000 };
  const retry = { retry: { attempts: 3 } };
  const pass: FlowWing.Plugin<string> = { run: (_, step) => step.execute() };
  const undoable = withUndo(work, nothing);

  const inFlow = (step: typeof undoable, app: Parameters<typeof createFlow>[0] = {}) =>
    createFlow(app)('f', async (_, { run }) => {
      let n = 0;
      for (let i = 0; i < steps; i++) n = await run(step, n);
      return n;
    });
  const withPlugin = createFlow({ plugins: { pass } })('f', async (_, { run }) => {
    let n = 0;
    for (let i = 0; i < steps; i++) n = await run(work, n, { pass: 'on' });
    return n;
  });
  const items = Array.from({ length: 10_000 }, (_, i) => i);
  const list = flow('list', (_, { run }) => run(each(work, { ...timeout, ...retry }), items));

  const plain = async () => {
    let n = 0;
    for (let i = 0; i < steps; i++) n = await work(n);
    return n;
  };
  const { signal } = new AbortController();
  return {
    'plain await': { steps, call: plain },
    'by hand: timeout, retry, undo, cancelling': { steps, call: () => byHand(signal) },
    'the same in a flow': { steps, call: inFlow(undoable, { ...timeout, ...retry }) },
    'a flow without options': { steps, call: inFlow(work) },
    'with timeout': { steps, call: inFlow(work, timeout) },
    'with retry': { steps, call: inFlow(work, retry) },
    'with withUndo': { steps, call: inFlow(undoable) },
    'with hooks': { steps, call: inFlow(work, { hooks: { onStart: nothing, onEnd: nothing } }) },
    'with a plugin': { steps, call: withPlugin },
    'with saveWith': { steps, call: () => inFlow(work)(undefined, { saveWith: (_, save) => save() }) },
    'each over 10,000 items, with timeout and retry': { steps: items.length, call: list },
  };
}
