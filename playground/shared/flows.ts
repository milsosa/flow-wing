// The flows that every platform has to run. All their work is calls to the services of `world.ts`.
import { createFlow, withUndo, type Flow, type FlowScope, type Scope } from 'flow-wing';

export interface Services {
  call(what: string): Promise<string>;
}
type S = FlowScope<Services>;

/** A step under one name that calls a service under another, so that a renamed step still does the same work. */
const step = (name: string, what = name) =>
  Object.defineProperty((_: void, { context }: Scope<Services>) => context.call(what), 'name', { value: name });

const flow = createFlow({ retry: false, timeout: 10_000 });
const reserve = withUndo(step('reserve'), step('undo reserve'));
const charge = withUndo(step('charge'), step('undo charge'));
const ship = step('ship');

const order = (body: (scope: S) => Promise<unknown>) =>
  flow('order', async (_: void, scope: S) => String(await body(scope)));

/** One step after the other. */
export const first = order(async ({ run }) => {
  await run(reserve);
  await run(charge);
  return run(ship);
});

/** What a deploy can change in `first`. A run that is open then has reserved and charged, and has not shipped. */
export const changes = {
  'a step added that the run has not reached': order(async ({ run }) => {
    await run(reserve);
    await run(charge);
    await run(step('pack'));
    return run(ship);
  }),
  'a done step renamed': order(async ({ run }) => {
    await run(reserve);
    await run(withUndo(step('chargeCard', 'charge'), step('undo charge')));
    return run(ship);
  }),
  'a step added before a done one': order(async ({ run }) => {
    await run(step('check'));
    await run(reserve);
    await run(charge);
    return run(ship);
  }),
  'a done step removed': order(async ({ run }) => {
    await run(charge);
    return run(ship);
  }),
  'the order of done steps changed': order(async ({ run }) => {
    await run(charge);
    await run(reserve);
    return run(ship);
  }),
  'a done step moved into a flow': order(async ({ run }) => {
    await run(reserve);
    await run(flow('pay', (_: void, { run }: S) => run(charge)));
    return run(ship);
  }),
} satisfies Record<string, Flow<void, string, Services>>;

const both = (name: string, one: string, two: string) =>
  flow(name, async (_: void, { run }: S) => {
    await run(withUndo(step(one), step(`undo ${one}`)));
    await run(withUndo(step(two), step(`undo ${two}`)));
  });
const flight = both('flight', 'seat', 'bag');
const hotel = both('hotel', 'room', 'breakfast');

/** Two flows at once, and then a step. */
export const trip = flow('trip', async (_: void, { run }: S) => {
  await Promise.all([run(flight), run(hotel)]);
  await run(charge);
  return run(ship);
});

export const flowFor = (kind: string, deployed: string): Flow<void, string, Services> =>
  kind === 'trip' ? trip : deployed === 'first' ? first : changes[deployed as keyof typeof changes];
