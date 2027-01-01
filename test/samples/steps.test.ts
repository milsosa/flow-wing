import assert from 'node:assert/strict';
import { setTimeout as sleep } from 'node:timers/promises';
import type { FlowError } from 'flow-wing';
import { describe, it } from 'vitest';
import { atOnce } from '../../docs/samples/steps/at-once.ts';
import { payWith } from '../../docs/samples/steps/choose.ts';
import { signUp } from '../../docs/samples/steps/context.ts';
import { resizeEach } from '../../docs/samples/steps/each.ts';
import { flowInFlow } from '../../docs/samples/steps/flow-in-flow.ts';
import { CardDeclined, checkOut } from '../../docs/samples/steps/match-failure.ts';
import { loadWithName } from '../../docs/samples/steps/named.ts';
import { publish } from '../../docs/samples/steps/publish-photo.ts';
import { runSteps } from '../../docs/samples/steps/run.ts';
import { inFlow, near, never, spy, timed } from './helpers.ts';

describe.concurrent('docs/steps.md', { timeout: 20_000 }, () => {
  it('a flow, with ordinary code between its steps', async () => {
    const createLink = spy((file: string) => `link to ${file}`);
    const sendLink = spy<[to: object], void>(() => {});
    const services = { checkSize: () => {}, upload: () => 'file', createLink, sendLink };
    assert.equal(await publish({ owner: 'ana', isPrivate: false }, services), 'file');
    assert.deepEqual(sendLink.calls[0]?.[0], { to: 'ana', link: 'link to file' });
    assert.equal(await publish({ owner: 'ana', isPrivate: true }, services), 'file');
    assert.equal(createLink.calls.length, 1);
  });

  it('run, and a time limit for one step', async () => {
    const services = { loadRates: () => [1], loadUser: () => 'ana', loadOrders: never };
    const { ms, error } = await timed(() => inFlow((run) => runSteps(run, '1', services)));
    near(ms, 3000);
    assert.match((error as FlowError).message, /^f > never: took longer/);
  });

  it('a name of its own', async () => {
    const get = () => {
      throw new Error('no such user');
    };
    await assert.rejects(
      inFlow((run) => loadWithName({ users: { get } }, run, '1')),
      { message: 'f > loadUser: no such user' },
    );
  });

  it('an error names the whole way', async () => {
    const loadOrders = () => {
      throw new Error('no connection');
    };
    const sendReport = flowInFlow({ loadUser: () => 'ana', loadOrders, sendEmail: () => {} });
    await assert.rejects(sendReport('1'), { message: 'sendReport > loadAccount > loadOrders: no connection' });
  });

  it('context', async () => {
    const welcomed = spy<[user: object], void>(() => {});
    const user = await signUp({ createUser: async (email) => ({ email }) }, welcomed);
    assert.deepEqual(user, { email: 'jane@example.com' });
    assert.equal(welcomed.calls[0]?.[0], user);
  });

  it('at once, and a failure cancels the others', async () => {
    const slow = (output: string) => () => sleep(100, output);
    const write = (page: object) => Object.values(page).join();
    const services = { loadUser: slow('user'), loadOrders: slow('orders'), loadPlan: slow('plan'), write };
    const start = Date.now();
    assert.equal(await atOnce(services)('1'), 'user,orders,plan');
    near(Date.now() - start, 100);

    const cancelled = spy(() => {});
    const loadUser = () => {
      throw new Error('no connection');
    };
    const loadOrders: typeof never = (id, scope) => never(id, scope).finally(cancelled);
    await assert.rejects(atOnce({ ...services, loadUser, loadOrders })('1'), /no connection/);
    await sleep(5);
    assert.equal(cancelled.calls.length, 1);
  });

  it('each, two at a time, in the same order', async () => {
    let busy = 0;
    let most = 0;
    const resize = async (file: string) => {
      most = Math.max(most, ++busy);
      await sleep(40 - Number(file) * 5); // the later ones are faster
      busy--;
      return file;
    };
    const files = ['1', '2', '3', '4', '5'];
    assert.deepEqual(await inFlow((run) => resizeEach(run, files, resize)), files);
    assert.equal(most, 2);
  });

  it('choosing a step, and matching a failure', async () => {
    const chargeCard = ({ number }: { number: string }) => {
      if (number === 'declined') throw new CardDeclined();
      if (number === 'no bank') throw new Error('no connection');
      return 'charged';
    };
    const pay = payWith({ chargeCard, review: () => 'in review', debit: () => 'debited' });
    assert.equal(await pay({ type: 'transfer', amount: 2000 }), 'in review');
    assert.equal(await pay({ type: 'transfer', amount: 20 }), 'debited');
    assert.equal(await pay({ type: 'voucher', code: 'A' }), 'used A');

    const checkout = checkOut(pay);
    assert.equal(await checkout({ type: 'card', number: '1' }), 'charged');
    assert.equal(await checkout({ type: 'card', number: 'declined' }), 'try another card');
    await assert.rejects(checkout({ type: 'card', number: 'no bank' }), /no connection/);
  });
});
