// Steps that come from variables, other files and helpers
import { asResult, each, flow, type FlowScope } from '@flow-wing/core';
import * as steps from './steps.ts';
import { channels, twice } from './steps.ts';

type Channel = keyof typeof channels;
interface Message {
  to: string;
  channel: Channel;
  urgent: boolean;
  people: string[];
}

const save = steps.saveDraft;
const notifyAll = async (run: FlowScope['run'], step: (to: string) => Promise<string>, people: string[]) => {
  for (const person of people) await run(step, person);
};
const archive = flow('archive', async (to: string, { run }) => run(steps.sendText, to));
const plans = [archive, steps.sendEmail] as const;

export const notify = flow('notify', async (message: Message, scope) => {
  const { run } = scope;
  await run(save, message.to);
  const send = channels[message.channel];
  await run(send, message.to);
  await run(message.urgent ? asResult(steps.sendText) : asResult(steps.sendEmail), message.to);
  await notifyAll(run, steps.sendEmail, message.people);
  const first = scope.run(steps.sendText, message.to);
  const second = run(twice(steps.sendEmail), message.to);
  await Promise.all([first, second]);
  await Promise.all(message.people.map((p) => run(archive, p)));
  if (!message.people.length) return 'nobody';
  await run(each(plans[1]), message.people);
  let last = steps.sendEmail;
  if (message.urgent) last = steps.sendText;
  await run(last, message.to);
  try {
    await run(steps.sendEmail, 'boss');
  } catch {
    await run(steps.sendText, 'boss');
  }
  return 'done';
});
await notify({ to: 'a', channel: 'text', urgent: false, people: ['x', 'y'] });
await notify({ to: 'a', channel: 'email', urgent: true, people: [] });
