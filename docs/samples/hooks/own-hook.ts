import type { Flow, Hook } from '@flow-wing/core';

export const ownHook = async (
  placeOrder: Flow<number, void>,
  order: number,
  console: { log: (...parts: unknown[]) => void },
) => {
  // #region
  const log: Hook = {
    onEnd: ({ path, kind }, { ok, ms }) => console.log(ok ? 'ok' : 'failed', kind, path.join(' > '), ms),
  };

  await placeOrder(order, { hooks: log });
  // #endregion
};
