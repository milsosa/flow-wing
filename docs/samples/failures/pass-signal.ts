import type { Scope } from '@flow-wing/core';

export const passSignal = (fetch: (url: string, options: { signal: AbortSignal }) => Promise<Response>) => {
  // #region
  const loadUser = async (id: string, { signal }: Scope) => {
    const answer = await fetch(`https://users.example.com/${id}`, { signal });
    return answer.text();
  };
  // #endregion
  return loadUser;
};
