// Lets any box with `data-full` fill the page, and go back. `data-full` says what is in it, for the name of the button.
// The box never moves in the document, so a run in it just goes on. It fills the page instead of the screen, because an iPhone only
// lets videos use the whole screen, and a page inside another one may not be allowed to.
import smaller from 'lucide-static/icons/minimize.svg?raw';
import larger from 'lucide-static/icons/maximize.svg?raw';
import '../styles/full-screen.css';

const LONG = 20; // lines

let goBack; // from the box that fills the page, if there is one

/** Whether its code or log is long, or cut off at the side. Anything else, such as a run or a picture, can always use more room. */
function needsRoom(box) {
  const text = box.querySelector(':scope > pre');
  if (!text || box.matches('.pane')) return true;
  const content = document.createRange();
  content.selectNodeContents(text);
  const room = text.clientWidth - 2 * parseFloat(getComputedStyle(text).paddingLeft);
  return content.getBoundingClientRect().width > room + 1 || text.textContent.trim().split('\n').length > LONG;
}

/** Nothing behind the box can be reached until this is undone: everything beside it, and beside what it is in. */
function shutOut(box) {
  const shut = [];
  for (let inner = box; inner !== document.body; inner = inner.parentElement) {
    for (const other of inner.parentElement.children) if (other !== inner && !other.inert) shut.push(other);
  }
  for (const other of shut) other.inert = true;
  return () => {
    for (const other of shut) other.inert = false;
  };
}

function fillPage(box, button) {
  const place = document.createElement('div'); // keeps the page behind it as it is
  const { width, height } = box.getBoundingClientRect();
  Object.assign(place.style, { width: `${width}px`, height: `${height}px` });
  box.before(place);
  const letBackIn = shutOut(box);
  // As a popover it lies above everything, wherever it is in the page. The class comes first: a popover is hidden until it is shown,
  // and that would start its animations again
  box.classList.add('fills-page');
  box.popover = 'manual';
  box.showPopover();
  face(button, true);
  button.focus({ preventScroll: true });
  return () => {
    box.hidePopover();
    box.removeAttribute('popover');
    box.classList.remove('fills-page');
    letBackIn();
    place.remove();
    face(button, false);
    button.focus({ preventScroll: true });
  };
}

function face(button, isLarge) {
  button.innerHTML = isLarge ? smaller : larger;
  button.title = isLarge ? 'Close full screen' : 'Full screen';
  button.ariaLabel = isLarge ? 'Close full screen' : `Full screen: ${button.closest('[data-full]').dataset.full}`;
}

function open(box, button) {
  goBack = fillPage(box, button);
  try {
    history.pushState({ fullScreen: true }, '');
  } catch {
    /* not allowed here, so the back gesture leaves the page */
  }
}
function close() {
  if (!goBack) return;
  goBack();
  goBack = undefined;
  if (history.state?.fullScreen) history.back();
}
addEventListener('popstate', close); // the back gesture
addEventListener('keydown', ({ key }) => key === 'Escape' && close());

if ('popover' in HTMLElement.prototype) {
  const sizes = new ResizeObserver((entries) => {
    for (const { target } of entries)
      if (!target.matches('.fills-page')) target.classList.toggle('can-fill', needsRoom(target));
  });
  for (const box of document.querySelectorAll('[data-full]')) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'full-screen icon';
    (box.querySelector(':scope > :is(.pane-top, .file)') ?? box).append(button);
    face(button, false);
    button.addEventListener('click', () => (box.matches('.fills-page') ? close() : open(box, button)));
    sizes.observe(box);
  }
  document.fonts?.ready.then(() => {
    for (const box of document.querySelectorAll('[data-full]')) (sizes.unobserve(box), sizes.observe(box));
  });
}
