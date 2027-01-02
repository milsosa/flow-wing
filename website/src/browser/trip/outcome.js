// How a trip ended, in words

const REASONS = {
  'Airline list': 'the airline list failed',
  Hotels: 'the hotels failed',
  'Reserve flight': 'the flight is sold out',
  'Reserve hotel': 'the hotel is full',
};

/** After how many ms the customer leaves: always before the trip ends, and while the hotel is being reserved if all goes well. */
export function leavesAfter(how) {
  const nothingToReserve =
    how['Airline list'] === 'fails' || ['Air One', 'Fly Two', 'Sky Three'].every((name) => how[name] === 'fails');
  return nothingToReserve ? 20 : 150;
}

/** flow-wing says where a step failed, and keeps the error itself as `cause`. */
function whyFailed(error, services) {
  const thrown = error.cause ?? error;
  const row = services.rowOf(thrown);
  return row ? (REASONS[row] ?? `${row} failed`) : thrown.message;
}

/** The customer's own row in the timeline. */
export function customerCall({ how, left, error, services, answeredAt }) {
  if (left) return { row: 'Customer', from: 0, to: leavesAfter(how), end: 'stopped', note: 'closes the page' };
  return {
    row: 'Customer',
    from: 0,
    to: answeredAt,
    end: error ? 'failed' : 'done',
    note: error ? `no trip: ${whyFailed(error, services)}` : 'gets the trip',
  };
}

function whatTheCustomerSees({ how, plain, left, offers, answeredAt }) {
  if (left)
    return {
      at: leavesAfter(how),
      text: `The customer sees: nothing. Their connection closed, ${plain ? 'but the work goes on' : 'so the server cancelled the flow'}`,
    };
  const trip =
    offers &&
    `${offers.map(({ from }) => from).join(' and ')} for $${offers.reduce((sum, { price }) => sum + price, 0)}`;
  return {
    at: answeredAt,
    text: `The customer sees: ${trip ?? '“Sorry, not available”'}, after ${Math.round(answeredAt)} ms`,
  };
}

/** The lines below the timeline, each with the time when it comes. `endedAt` is when the last service call was over. */
export function outcomeOf(ending, endedAt) {
  const { left, error, services, answeredAt } = ending;
  const reserved = [...services.reserved.values()].join(' and ');
  const isForNobody = reserved && (left || error);
  return [
    whatTheCustomerSees(ending),
    ...(error && !left ? [{ at: answeredAt, text: `Why: ${whyFailed(error, services)}` }] : []),
    {
      at: endedAt,
      text: isForNobody
        ? `Still reserved, for nobody: ${reserved}`
        : `Still reserved afterwards: ${reserved || 'nothing'}`,
    },
  ];
}
