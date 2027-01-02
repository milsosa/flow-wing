// Starts the demos of a page. A demo has its recorded runs beside it, or runs in the browser: then demos/ has its flows and cases.
import { slug } from '../code/slug.js';
import { demo } from './demo-view.js';

const started = new Map();
for (const box of document.querySelectorAll('[data-demo]')) {
  const recorded = box.querySelector('.recorded');
  const { default: spec } = recorded
    ? { default: JSON.parse(recorded.textContent) }
    : await import(`./demos/${box.dataset.demo}.js`);
  started.set(box.id, demo(box, spec));
}

// A link in the text can choose a case: <a href="#demo" data-play="The scanner hangs">
document.addEventListener('click', ({ target }) => {
  const link = target.closest('a[data-play]');
  if (link) started.get(link.hash.slice(1))?.choose(link.dataset.play);
});

// The address can choose a case or a file too: example-signup.html#the-email-is-wrong, example-orders.html#servicests
function chooseFromAddress() {
  const wanted = decodeURIComponent(location.hash.slice(1));
  for (const { cases, choose, showFile } of started.values()) {
    const title = cases.find((one) => slug(one) === wanted);
    if (title) choose(title);
    else if (wanted) showFile(wanted);
  }
}
addEventListener('hashchange', chooseFromAddress);
chooseFromAddress();
