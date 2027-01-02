// The time of the demos that run in the browser. Every wait takes exactly as long as it says, also on a slow or busy computer, where
// real timers come late and a run would end in another way. Nobody waits for it: once nothing is left to do, the clock jumps to the
// next timer. flow-wing gets its timers here too, see demo-clock.js.
let now = 0;
let lastId = 0;
let jumping = false;
const timers = new Map(); // { at, wake } by id, oldest first

// After the promises that are ready. Unlike a real timer, a message isn't held back in a tab that nobody looks at
const { port1, port2 } = new MessageChannel();
const jumpLater = () => {
  if (jumping || timers.size === 0) return;
  jumping = true;
  port2.postMessage('jump');
};
port1.onmessage = () => {
  jumping = false;
  const [next] = [...timers].sort(([, one], [, other]) => one.at - other.at);
  if (!next) return;
  const [id, { at, wake }] = next;
  timers.delete(id);
  now = at;
  jumpLater();
  wake();
};

export function setTimeout(wake, ms = 0, ...values) {
  lastId += 1;
  timers.set(lastId, { at: now + ms, wake: () => wake(...values) });
  jumpLater();
  return lastId;
}

export const clearTimeout = (id) => void timers.delete(id);

export const performance = { now: () => now };

/** Like `setTimeout` of node:timers/promises. */
export const sleep = (ms, value, { signal } = {}) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const timer = setTimeout(resolve, ms, value);
    signal?.addEventListener('abort', () => (clearTimeout(timer), reject(signal.reason)), { once: true });
  });
