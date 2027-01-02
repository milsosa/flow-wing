// What each picture shows. The flows are real, and only the work inside their steps is simulated.
import { onOrderPlaced } from '../../../examples/orders/order.ts';
import { InMemory, Refused } from '../../../examples/orders/services.ts';
import type { Outcome } from '../../../examples/orders/services.ts';
import { each, flow, withUndo } from 'flow-wing';
import type { Scope } from 'flow-wing';
import { Film } from './film.ts';
import { draw } from './timeline.ts';

async function oneByOne() {
  const film = new Film();
  const actAndReturn = async <Value>(lane: string, value: Value) => {
    await film.act(lane, 400, { text: JSON.stringify(value) });
    return value;
  };
  const convert = flow('convert', async (n: number, { run }) => {
    const doubled = await run((value: number) => actAndReturn('double', value * 2), n);
    const more = await run((value: number) => actAndReturn('add one', value + 1), doubled);
    return run((value: number) => actAndReturn('to text', String(value)), more);
  });
  await film.record(() => convert(3));
  return draw('Three steps, one after the other', {
    title: 'Each step gets the answer of the one before',
    flow: 'convert',
    film,
  });
}

async function atOnce() {
  const film = new Film();
  const createReport = flow('createReport', async (_: void, { run }) => {
    await Promise.all([
      run(() => film.act('user', 500)),
      run(() => film.act('orders', 1100)),
      run(() => film.act('plan', 300)),
    ]);
    await run(() => film.act('write', 400));
  });
  await film.record(() => createReport());
  return draw('Three steps at once, and then a fourth', {
    title: 'Three steps at once, and the next one waits for all',
    flow: 'createReport',
    film,
  });
}

async function fiveItems() {
  const film = new Film();
  const resize = (ms: number, { path }: Scope) => film.act(`photo ${Number(path.at(-1)?.slice(1, -1)) + 1}`, ms);
  const resizePhotos = flow('resizePhotos', (photos: number[], { run }) =>
    run(each(resize, { concurrency: 2 }), photos),
  );
  await film.record(() => resizePhotos([600, 300, 500, 400, 300]));
  return draw('Five photos, two at a time', { title: 'Five photos, two at a time', flow: 'resizePhotos', film });
}

async function tryAgain() {
  const film = new Film();
  const answers = [{ ms: 5000 }, { ms: 400, fails: 'busy' }, { ms: 500 }];
  const callPaymentService = (_: void, { signal }: Scope) => {
    const { ms, ...answer } = answers.shift()!;
    return film.act('call payments', ms, { ...answer, signal });
  };
  const pay = flow('pay', async (_: void, { run }) => {
    await run(callPaymentService, undefined, {
      timeout: 1000,
      retry: { attempts: 3, delay: 300, backoff: 'constant' },
    });
    await run(() => film.act('receipt', 400));
  });
  await film.record(() => pay());
  return draw('The payment service times out, is busy, and then answers', {
    title: 'The payment service is asked again',
    flow: 'pay',
    film,
    notes: { 'call payments': 'up to 3 tries, 1 s each' },
  });
}

async function rollBack() {
  const film = new Film();
  const upload = (lane: string, ms: number) =>
    withUndo(
      () => film.act(lane, ms),
      () => film.act(lane, 400, { undoes: true }),
    );
  const publishPhoto = flow('publishPhoto', async (_: void, { run }) => {
    await run(upload('upload photo', 500));
    await run(upload('upload preview', 400));
    await run(() => film.act('save record', 500, { fails: 'database is down' }));
  });
  await film.record(() => publishPhoto().catch(() => {}));
  return draw('Saving the record fails, so the preview is deleted, and then the photo', {
    title: 'Saving fails, so the uploads are undone',
    flow: 'publishPhoto',
    film,
  });
}

/** Runs the order example against its own services, which take some time here. */
async function filmOrder(courierRefuses: boolean) {
  const film = new Film();
  const services = new InMemory();
  let charges = 0;
  const call = async <T>(lane: string, ms: number, work: () => Promise<T>, undoes = false) => {
    await film.act(lane, ms, { undoes });
    return work();
  };
  const context = {
    worker: 'worker 1',
    orders: {
      claim: (id: string, worker: string) => call('claim', 150, () => services.orders.claim(id, worker)),
      start: (id: string) => call('start order', 200, () => services.orders.start(id)),
      cancel: (id: string) => call('start order', 200, () => services.orders.cancel(id), true),
      save: (outcome: Outcome, worker: string) =>
        call('save outcome', 200, () => services.orders.save(outcome, worker)),
    },
    stock: {
      reserve: (id: string) => call('reserve stock', 250, () => services.stock.reserve(id)),
      release: (id: string) => call('reserve stock', 200, () => services.stock.release(id), true),
    },
    payments: {
      charge: async (id: string) => {
        if (++charges > 1) return call('charge card', 350, () => services.payments.charge(id));
        // The first call never answers. The flow gives up on it after a second.
        await film.act('charge card', 1000, { fails: 'timed out' }).catch(() => {});
        return new Promise<never>(() => {});
      },
      refund: (id: string) => call('charge card', 300, () => services.payments.refund(id), true),
    },
    courier: {
      ship: async (id: string) => {
        if (!courierRefuses) return call('ship parcel', 350, () => services.courier.ship(id));
        await film.act('ship parcel', 350, { fails: 'address unknown, so not tried again' }).catch(() => {});
        throw new Refused('address unknown');
      },
      cancel: (id: string) => call('ship parcel', 200, () => services.courier.cancel(id), true),
    },
    events: {
      publish: async (outcome: Outcome) => {
        await film.act('publish', 150, { text: outcome.type });
        return services.events.publish(outcome);
      },
    },
  };
  return film.record(() => onOrderPlaced({ id: '1' }, { context }));
}

async function order() {
  const sharedLabels = { flow: 'onOrderPlaced', aside: 'every step: up to 3 tries, 1 s each' };
  return draw(
    'Two orders: one is shipped after a second try to charge the card, and one is undone because the courier refuses',
    {
      title: 'The payment service doesn’t answer at first, and the order is shipped',
      film: await filmOrder(false),
      ...sharedLabels,
    },
    { title: 'The courier refuses, so everything is undone', film: await filmOrder(true), ...sharedLabels },
  );
}

export const pictures = {
  'one-by-one': oneByOne,
  'at-once': atOnce,
  each: fiveItems,
  retry: tryAgain,
  undo: rollBack,
  order,
};
