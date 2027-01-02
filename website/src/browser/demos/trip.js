// The demo on the home page. It runs the two files that the page shows, with the real flow-wing and with services that note every call
import { performance, setTimeout } from '../clock.js';
import { placeEvents, recordTo } from '../flow-events.js';
import * as flowWing from '@flow-wing/core';
import { flows } from '../flows/trip.js';
import { cases, choices } from '../trip/cases.js';
import { customerCall, leavesAfter, outcomeOf } from '../trip/outcome.js';
import { recordServices } from '../trip/services.js';
import runPlainFile from '../../../demo-code/trip/plain.ts?as-function';
import runFlowFile from '../../../demo-code/trip/trip.ts?as-function';

const CITY = 'Lisbon';
const createServer = () => ({ listen() {} }); // there are no requests on the page: it calls the trip itself

/** What the files import, with the services of this run, and hooks that write down what flow-wing says. */
function importsFor(services, now) {
  const [log, events] = [[], []];
  const write = (text) => log.push({ at: now(), text });
  const createRunner = ({ hooks }) =>
    flowWing.createRunner({ hooks: [hooks, recordTo((event) => events.push(event), now)] });
  return {
    log,
    events,
    imports: {
      ...flowWing,
      createRunner,
      createServer,
      createServices: () => services,
      console: { info: write, error: write },
    },
  };
}

/** Runs the trip once. `how` says how each service behaves, and whether the customer leaves. */
async function play(how, { plain }) {
  const start = performance.now();
  const now = () => performance.now() - start;
  const services = recordServices(how, now);
  const { log, events, imports } = importsFor(services, now);
  const { reserveTrip, runner } = await (plain ? runPlainFile : runFlowFile)(imports);

  const page = new AbortController(); // stands for the connection: the server aborts it when the customer leaves
  const left = how.Customer === 'leaves';
  if (left) setTimeout(() => page.abort(new Error('the customer left')), leavesAfter(how));

  const trip = plain ? reserveTrip(CITY) : runner.run(reserveTrip, CITY, { signal: page.signal });
  const result = await trip.then(
    (offers) => ({ offers }),
    (error) => ({ error }),
  );
  const ending = { ...result, how, plain, left, services, answeredAt: now() };
  await services.finish();
  return {
    calls: [...services.calls, customerCall(ending)],
    events: placeEvents(events, flows[0]),
    log,
    outcome: outcomeOf(ending, now()),
  };
}

export default { flows, play, choices, cases };
