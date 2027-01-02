// Sign up a new user
//
// Creates the user, loads the plan and friends in parallel, and invites the friends two at a time. A friend without an
// address is left out.
//
// Run it: node examples/signup.ts
import { setTimeout as sleep } from 'node:timers/promises';
import { asResult, each, flow } from '@flow-wing/core';
import type { FlowError, FlowScope, Scope } from '@flow-wing/core';

interface Context {
  log: (line: string) => void;
}

const parseEmail = (raw: string) => {
  const email = raw.trim().toLowerCase();
  if (!email.includes('@')) throw new Error(`"${raw}" is not an email`);
  return email;
};

const createUser = async (email: string) => sleep(90, { id: 1, email });

const loadPlan = async (_id: number, { signal }: Scope) => sleep(140, 'free', { signal });
const loadFriends = async () => sleep(90, ['ana', 'luis', 'unknown']);

// A flow is an async function, so it can be a step of another flow.
const loadProfile = flow('loadProfile', async (user: { id: number; email: string }, { run }) => {
  const [plan, friends] = await Promise.all([run(loadPlan, user.id), run(loadFriends, user.id)]);
  return { user, plan, friends };
});

const invite = async (name: string, { context }: Scope<Context>) => {
  await sleep(110);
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

const context: Context = { log: (line) => console.log(`  ${line}`) };

const runSignup = async (text: string, signal?: AbortSignal) => {
  try {
    const { user, plan, invited } = await signup(text, { context, signal });
    return `${user.email} is on the ${plan} plan, and ${invited.join(' and ')} got an invitation`;
  } catch (error) {
    return (error as FlowError).message;
  }
};

/** What can happen. Each case tells how it ended. */
export const cases = {
  'Everything works': () => runSignup('  Jane@Example.com '),
  'The email is wrong': () => runSignup('not an email'),
  'It takes too long': () => runSignup('jane@example.com', AbortSignal.timeout(150)),
};

if (import.meta.main) {
  for (const [title, run] of Object.entries(cases)) {
    console.log(title);
    console.log(`  ${await run()}`);
  }
}
