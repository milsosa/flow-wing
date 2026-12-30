// Runs offline: node examples/signup.ts
import { setTimeout as sleep } from 'node:timers/promises';
import { all, attempt, each, flow, FlowError } from '../src/index.ts';

interface Context {
  log: (line: string) => void;
}

const parseEmail = (raw: string) => {
  const email = raw.trim().toLowerCase();
  if (!email.includes('@')) throw new Error(`"${raw}" is not an email`);
  return email;
};

const createUser = async (email: string) => ({ id: 1, email });

// A flow is an async function, so it can be a step of another flow.
const loadProfile = flow<{ id: number; email: string }, Context>('loadProfile').pipe(
  all({
    user: (user) => user,
    plan: async (_, { signal }) => sleep(50, 'free', { signal }),
    friends: async () => ['ana', 'luis', 'unknown'],
  }),
);

const invite = async (name: string, { context }: { context: Context }) => {
  if (name === 'unknown') throw new Error('no address');
  context.log(`invited ${name}`);
  return name;
};

const signup = flow<string, Context>('signup')
  .pipe(parseEmail)
  .pipe(createUser)
  .pipe(loadProfile)
  .pipe('invite friends', async (profile, { invoke }) => {
    const invites = await invoke(each(attempt(invite), { concurrency: 2 }), profile.friends);
    return { ...profile, invited: invites.flatMap((i) => (i.ok ? [i.value] : [])) };
  });

const context: Context = { log: (line) => console.log('-', line) };

console.log(await signup('  Milton@Example.com ', { context }));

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
