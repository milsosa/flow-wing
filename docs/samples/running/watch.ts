import type { Runner } from 'flow-wing';

export const showProgress = (
  runner: Runner,
  order: { id: string },
  request: { signal: AbortSignal },
  send: (text: string) => void,
) => {
  // #region
  const stop = runner.watch(order.id, {
    onStart: ({ name }) => send(`${name} started`),
    onEnd: ({ isOutermostFlow }) => {
      if (isOutermostFlow) send('done');
    },
  });
  if (!stop) send('not running'); // it has ended, or runs in another process
  request.signal.addEventListener('abort', () => stop?.()); // the visitor left again, and the order carries on
  // #endregion
};
