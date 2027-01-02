// What can happen on the trip: how each row of the timeline can behave, and the cases to choose from
const airline = [
  ['', 'succeeds'],
  ['slow', 'is slow'],
  ['fails', 'fails'],
];

export const choices = {
  'Airline list': [
    ['', 'succeeds'],
    ['fails', 'fails'],
  ],
  'Air One': airline,
  'Fly Two': airline,
  'Sky Three': airline,
  Hotels: [
    ['', 'succeeds'],
    ['once', 'fails once'],
    ['fails', 'fails'],
  ],
  'Reserve flight': [
    ['', 'succeeds'],
    ['fails', 'sold out'],
  ],
  'Reserve hotel': [
    ['', 'succeeds'],
    ['fails', 'is full'],
  ],
  Customer: [
    ['', 'waits'],
    ['leaves', 'leaves'],
  ],
};

export const cases = [
  { title: 'The hotel is full', run: { 'Sky Three': 'slow', 'Reserve hotel': 'fails' } },
  { title: 'An airline is slow', run: { 'Sky Three': 'slow' } },
  { title: 'No airline answers', run: { 'Air One': 'fails', 'Fly Two': 'slow', 'Sky Three': 'fails' } },
  { title: 'A service fails once', run: { Hotels: 'once' } },
  { title: 'The customer leaves', run: { Customer: 'leaves' } },
  { title: 'Everything works', run: {} },
];
