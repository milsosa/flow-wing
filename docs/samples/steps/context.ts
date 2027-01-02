import { flow, type FlowScope, type Scope } from '@flow-wing/core';

interface User {
  email: string;
}
interface Db {
  createUser(email: string): Promise<User>;
}

export const signUp = async (db: Db, sendWelcome: (user: User) => void) => {
  // #region
  interface Services {
    db: Db;
  }

  const createUser = (email: string, { context }: Scope<Services>) => context.db.createUser(email);

  const signup = flow('signup', async (email: string, { run }: FlowScope<Services>) => {
    const user = await run(createUser, email);
    await run(sendWelcome, user);
    return user;
  });

  const user = await signup('jane@example.com', { context: { db } });
  // #endregion
  return user;
};
