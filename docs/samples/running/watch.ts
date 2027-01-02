import type { Runner } from '@flow-wing/core';

export const showProgress = (
  runner: Runner,
  order: { id: string },
  request: { signal: AbortSignal },
  send: (text: string) => void,
) => {
  // #region
  const stop = runner.watch(order.id, {
    onStart: ({ name }) => send(`${name} started`),
    onEnd: ({ path }) => {
      if (path.length === 1) send('done'); // the flow itself
    },
  });
  if (!stop) send('not running'); // it has ended, or runs in another process
  request.signal.addEventListener('abort', () => stop?.()); // the visitor left again, and the order carries on
  // #endregion
};
