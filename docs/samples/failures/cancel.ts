import type { Flow } from '@flow-wing/core';

export const cancelSignup = async (signup: Flow<string, void>, email: string) => {
  // #region
  await signup(email, { signal: AbortSignal.timeout(5000) });
  // #endregion
};
