import type { FlowError, FlowScope } from '@flow-wing/core';

// The service here is busy the first time. An id it doesn't know fails in another way
let calls = 0;
const loadCustomer = async (id: string) => {
  calls++;
  if (id === 'unknown') throw new Error(id);
  if (calls === 1) throw new RateLimited();
};
export const callsSoFar = () => calls;

// #region
// Your own error, thrown by loadCustomer when the server answers "too many requests" and how long to wait
class RateLimited extends Error {
  retryAfterMs = 1000;
}

const whenServerSays = (error: FlowError, failures: number) =>
  error.cause instanceof RateLimited && failures < 10 && error.cause.retryAfterMs;
// #endregion

export const waitAsTold = async (run: FlowScope['run'], id: string) => {
  // #region
  await run(loadCustomer, id, { retry: whenServerSays });
  // #endregion
};
