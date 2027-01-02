import { named, type FlowScope } from '@flow-wing/core';

interface Db {
  users: { get(id: string): string };
}

export const loadWithName = async (db: Db, run: FlowScope['run'], id: string) => {
  // #region
  const loadUser = named('loadUser', async (id: string) => db.users.get(id));

  await run(loadUser, id); // stays `loadUser` in a minified build
  // #endregion
};
