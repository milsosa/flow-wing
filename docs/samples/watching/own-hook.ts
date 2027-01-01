import type { Flow, Hooks } from 'flow-wing';

export const ownHook = async (
  placeOrder: Flow<number, void>,
  order: number,
  console: { log: (...parts: unknown[]) => void },
) => {
  // #region
  const log: Hooks = {
    onEnd: ({ path, kind }, { ok, ms }) => console.log(ok ? 'ok' : 'failed', kind, path.join(' > '), ms),
  };

  await placeOrder(order, { hooks: log });
  // #endregion
};
