import { logTo, type Flow, type Logger } from '@flow-wing/core';

interface Db {
  name: string;
}

export const runWithOptions = async (signup: Flow<string, string, { db: Db }>, db: Db, console: Logger) => {
  // #region
  const user = await signup('jane@example.com', {
    context: { db }, // whatever your steps need, given to each of them
    signal: AbortSignal.timeout(5000), // cancels the whole flow
    hooks: logTo(console), // watches every step
  });
  // #endregion
  return user;
};
