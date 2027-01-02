// Shows a flow as a picture, with a run on top of it.
import { draw, stateOf } from './draw.js';

const SMALLEST = 0.85; // smaller than this is hard to read
const LARGEST = 1.6; // if the picture fills the page
const innerFlows = (nodes) =>
  nodes.flatMap((node) => [
    ...(node.type === 'step' && node.body?.length ? [node.key] : []),
    ...(node.undo?.body?.length ? [node.undo.key, ...innerFlows(node.undo.body)] : []),
    ...(node.ways ? node.ways.flatMap(({ body }) => innerFlows(body)) : innerFlows(node.body ?? [])),
  ]);

let pictures = 0;

/**
 * Draws into `place`. `onChoose` is told where the code of a step starts when somebody taps it, or undefined if they tap it again.
 * `onLayout` is called when the direction may have changed.
 */
export function flowView(place, { onChoose, onLayout }) {
  const id = `-${++pictures}`;
  let flow;
  let events;
  let time = 0;
  let layout;
  let across; // true or false once somebody has chosen a direction
  let room; // how many lines each step needs for what it says during this run, so that nothing moves while it plays
  let drawn; // how many events the picture shows, so that it is only drawn again when that changes
  let chosen;

  const happened = () => events.filter(({ t }) => t <= time).length;
  const options = (count = happened()) => ({
    ...layout,
    id,
    room,
    selected: chosen,
    open: (key) => !layout.closed.has(key),
    state: stateOf(events, count),
  });
  function makeRoom() {
    room = new Map();
    for (let count = 1; count <= events.length; count++) {
      for (const [key, rows] of draw(flow, options(count)).rows) room.set(key, Math.max(rows, room.get(key) ?? 0));
    }
  }

  /** As chosen, and then a wide picture scrolls. Otherwise across if there is room, and downwards if not. What still doesn't fit is closed, the innermost flow first. */
  function fit() {
    const fits = (next) => {
      layout = next;
      return draw(flow, options()).width * SMALLEST <= place.clientWidth;
    };
    const closed = new Set();
    const fitsAcross = across !== false && fits({ down: false, closed });
    if (fitsAcross || across || fits({ down: true, closed })) return;
    for (const key of innerFlows(flow.body).sort((a, b) => b.split('>').length - a.split('>').length)) {
      closed.add(key);
      if (fits({ down: true, closed })) return;
    }
  }
  const nameOf = ({ dataset }) => dataset.key ?? dataset.close;
  function render() {
    if (!flow || !place.clientWidth) return;
    if (!layout) {
      fit();
      onLayout();
    }
    if (!room) makeRoom();
    if (drawn === happened()) return;
    drawn = happened();
    const picture = draw(flow, options());
    const scale = scaleOf(picture);
    const focused = place.contains(document.activeElement) && nameOf(document.activeElement);
    place.innerHTML = picture.svg;
    place.firstChild.setAttribute('width', picture.width * scale);
    place.firstChild.setAttribute('height', picture.height * scale);
    follow();
    if (focused)
      [...place.querySelectorAll('[tabindex]')]
        .find((part) => nameOf(part) === focused)
        ?.focus({ preventScroll: true });
  }
  /** As wide as its place, if it can be read then. It only grows if it fills the page, and then no higher than that. */
  function scaleOf({ width, height }) {
    const inWidth = place.clientWidth / width;
    const largest = place.closest('.fills-page') ? Math.max(1, Math.min(LARGEST, place.clientHeight / height)) : 1;
    return Math.max(SMALLEST, Math.min(largest, inWidth));
  }
  /** Keeps what runs in view when the picture is larger than its place. Scrolls the picture, never the page. */
  function follow() {
    const running = [...place.querySelectorAll('.cell.running')].at(-1);
    if (!running) return;
    const [inner, outer] = [running, place].map((one) => one.getBoundingClientRect());
    if (inner.left < outer.left || inner.right > outer.right)
      place.scrollLeft += inner.left - outer.left - outer.width / 4;
    if (inner.top < outer.top || inner.bottom > outer.bottom)
      place.scrollTop += inner.top - outer.top - outer.height / 4;
  }
  const again = () => {
    drawn = undefined;
    room = undefined;
    render();
  };

  function choose({ target }) {
    const part = target.closest('[data-open],[data-close],[data-from]');
    if (!part) return;
    const { open, close, from } = part.dataset;
    if (open) layout.closed.delete(open);
    else if (close) layout.closed.add(close);
    else {
      chosen = chosen === Number(from) ? undefined : Number(from);
      onChoose(chosen);
    }
    again();
  }
  place.addEventListener('click', choose);
  place.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    event.preventDefault();
    choose(event);
  });
  let width = 0;
  new ResizeObserver(() => {
    if (Math.abs(place.clientWidth - width) < 20) return;
    width = place.clientWidth;
    layout = undefined;
    again();
  }).observe(place);

  return {
    show(nextFlow, nextEvents) {
      if (flow !== nextFlow) layout = undefined;
      flow = nextFlow;
      events = nextEvents;
      chosen = undefined;
      again();
    },
    at(ms) {
      time = ms;
      render();
    },
    turn(isAcross) {
      across = isAcross;
      layout = undefined;
      again();
    },
    isAcross: () => layout && !layout.down,
  };
}
