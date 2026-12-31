// Runs offline: node examples/signup.ts
import { setTimeout as sleep } from 'node:timers/promises';
import { asResult, each, flow, FlowError } from '../src/index.ts';
import type { FlowScope, Scope } from '../src/index.ts';

interface Context {
  log: (line: string) => void;
}

const parseEmail = (raw: string) => {
  const email = raw.trim().toLowerCase();
  if (!email.includes('@')) throw new Error(`"${raw}" is not an email`);
  return email;
};

const createUser = async (email: string) => ({ id: 1, email });

const loadPlan = async (_id: number, { signal }: Scope) => sleep(50, 'free', { signal });
const loadFriends = async () => ['ana', 'luis', 'unknown'];

// A flow is an async function, so it can be a step of another flow.
const loadProfile = flow('loadProfile', async (user: { id: number; email: string }, { run }) => {
  const [plan, friends] = await Promise.all([run(loadPlan, user.id), run(loadFriends, user.id)]);
  return { user, plan, friends };
});

const invite = async (name: string, { context }: { context: Context }) => {
  if (name === 'unknown') throw new Error('no address');
  context.log(`invited ${name}`);
  return name;
};

const signup = flow('signup', async (text: string, { run }: FlowScope<Context>) => {
  const email = await run(parseEmail, text);
  const user = await run(createUser, email);
  const profile = await run(loadProfile, user);
  const invites = await run(each(asResult(invite), { concurrency: 2 }), profile.friends);
  return { ...profile, invited: invites.flatMap((i) => (i.ok ? [i.value] : [])) };
});

const context: Context = { log: (line) => console.log('-', line) };

console.log(await signup('  Jane@Example.com ', { context }));

try {
  await signup('not an email', { context });
} catch (error) {
  if (error instanceof FlowError) console.log(error.message);
}

try {
  await signup('a@b.c', { context, signal: AbortSignal.timeout(10) });
} catch (error) {
  if (error instanceof FlowError) console.log(error.message);
}
