import type { Locks } from '../types/locks.ts';

/** Locks for this process. Whoever asked first goes first. */
export function memoryLocks(): Locks {
  const last = new Map<string, Promise<void>>();
  return {
    async request(name, { signal }, work) {
      signal.throwIfAborted();
      const before = last.get(name);
      let free = () => {};
      const freed = new Promise<void>((resolve) => (free = resolve));
      // Whoever gives up waiting still leaves the queue in order.
      const turn = Promise.all([before, freed]).then(() => {
        if (last.get(name) === turn) last.delete(name);
      });
      last.set(name, turn);
      try {
        if (before) await orAborted(before, signal);
        return await work({ name });
      } finally {
        free();
      }
    },
  };
}

function orAborted(promise: Promise<void>, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
    void promise.then(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    });
  });
}
