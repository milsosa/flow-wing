import { createFlow, type FlowScope, type Scope } from '@flow-wing/core';
import { callsPerSecond, limits } from './plugins.ts';

interface Db {
  save(customer: string): void;
}

const customerServiceLimit = callsPerSecond(10);
const fetchCustomer = (id: string) => `customer ${id}`;
const saveCustomer = (customer: string, { context }: Scope<{ db: Db }>) => context.db.save(customer);

// #region
const plugins = { limit: limits() };
const flow = createFlow({ plugins });

const importCustomer = flow('importCustomer', async (id: string, { run }: FlowScope<{ db: Db }, typeof plugins>) => {
  const customer = await run(fetchCustomer, id, { limit: customerServiceLimit }); // the limit from above
  await run(saveCustomer, customer); // uses the database from the context
});
// #endregion
export { importCustomer };
