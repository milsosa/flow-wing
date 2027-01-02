// Play, pause, replay, step and a slider, for a run or for a picture. The animations themselves are plain CSS.
const ICONS = {
  replay: 'M12 5a7 7 0 1 1-6.6 4.7M12 1.5 8 5l4 3.5',
  back: 'M17 6 9 12l8 6ZM6 6v12',
  play: 'M8 5.5v13l10-6.5Z',
  pause: 'M9 6v12M15 6v12',
  forward: 'm7 6 8 6-8 6ZM18 6v12',
};
const button = (act, name) =>
  `<button type="button" data-act="${act}" aria-label="${name}" title="${name}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="${ICONS[act]}"/></svg></button>`;
const CLOSE = 200; // what ends within this many ms counts as one step

/**
 * `root` is an element or a shadow root. Its CSS animations run while `host` has the class `play`.
 * `slow` is how many times slower than the real run it is shown, or a function that tells it; with it, the bar shows the time.
 * `--all` on `host` is the length of its time axis, so that the slider fits under it.
 * `moments` gives the times to step to, for what isn't a CSS animation. `onSeek` is told the time that is shown.
 * It waits while none of the elements in `seenIn` is in sight.
 */
export function player({
  host,
  root = host,
  bar,
  slow: slowdown,
  name,
  moments = () => [],
  onSeek = () => {},
  seenIn = [bar.parentElement],
}) {
  let animations = [];
  let steps = []; // the moments to step to: each is the end of something
  let end = 1;
  let all = 1; // the length of the slider
  let now = 0;
  let speed = 1;
  let playing = false;
  const inSight = new Set();
  let slow; // of the run that is loaded
  let last; // when the last frame was drawn

  bar.classList.add('player');
  bar.setAttribute('role', 'group');
  bar.setAttribute('aria-label', `Player: ${name}`);
  bar.innerHTML = `<span class="buttons">${button('back', 'One step back')}${button('play', 'Play')}${button('forward', 'One step forward')}${slowdown ? '<button type="button" class="speed" data-act="speed" aria-label="Speed: 1×" title="Speed">1×</button>' : ''}${slowdown ? '<output></output>' : ''}</span>
    <input type="range" min="0" step="1" value="0" aria-label="Time in the run">`;
  const slider = bar.querySelector('input');
  const time = bar.querySelector('output');
  const toggle = bar.querySelector('[data-act=play]');

  const label = () => {
    if (!slow) return `${Math.round((100 * now) / end)} %`;
    const ms = now / slow;
    return end / slow < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(2)} s`;
  };
  function seek(to) {
    now = Math.min(Math.max(to, 0), end);
    for (const animation of animations) animation.currentTime = now;
    slider.value = now;
    slider.style.setProperty('--at', `${(100 * now) / all}%`);
    slider.setAttribute('aria-valuetext', label());
    if (time) time.textContent = label();
    host.style.setProperty('--now', now);
    host.classList.toggle('over', now >= end);
    onSeek(now);
    face();
  }
  // One button: pause while it plays, replay at the end, play otherwise
  function face() {
    const act = playing ? 'pause' : now >= end ? 'replay' : 'play';
    if (toggle.dataset.face === act) return;
    toggle.dataset.face = act;
    toggle.querySelector('path').setAttribute('d', ICONS[act]);
    toggle.ariaLabel = toggle.title = { pause: 'Pause', replay: 'Replay', play: 'Play' }[act];
  }
  function set(next) {
    playing = next;
    last = undefined;
    face();
    if (playing) requestAnimationFrame(frame);
  }
  function frame(at) {
    if (!playing) return;
    if (inSight.size > 0 && last !== undefined) seek(now + speed * Math.min(at - last, 100)); // waits while it is out of sight
    last = at;
    if (now >= end) set(false);
    else requestAnimationFrame(frame);
  }
  const play = () => {
    if (now >= end) seek(0);
    set(true);
  };
  function changeSpeed(button) {
    speed = { 1: 2, 2: 0.5, 0.5: 1 }[speed];
    button.textContent = `${speed}×`;
    button.ariaLabel = `Speed: ${speed}×`;
  }
  const step = (way) => {
    set(false);
    seek(way > 0 ? (steps.find((at) => at > now + 1) ?? end) : (steps.findLast((at) => at < now - 1) ?? 0));
  };

  /** Finds the animations again, after something in `root` changed. */
  function load(at) {
    slow = typeof slowdown === 'function' ? slowdown() : slowdown;
    host.classList.remove('play');
    void host.offsetWidth;
    host.classList.add('play');
    const found = root.getAnimations({ subtree: true });
    animations = found.filter(
      (animation) => animation instanceof CSSAnimation && !animation.effect.target.closest?.('.player'),
    );
    const ends = animations
      .map(({ effect }) => {
        const { delay, duration, iterations } = effect.getTiming();
        if (iterations !== Infinity) return delay + duration;
        return effect.getKeyframes().at(-2).computedOffset * duration; // a picture: the rest of its loop is a pause
      })
      .concat(moments())
      .sort((a, b) => a - b);
    steps = [];
    for (let first = -Infinity; ends.length > 0;) {
      const next = ends.shift();
      if (next - first < CLOSE) steps[steps.length - 1] = next;
      else {
        steps.push(next);
        first = next;
      }
    }
    end = steps.at(-1) ?? 1;
    all = Math.max(end, Number(getComputedStyle(host).getPropertyValue('--all')) || 0);
    slider.max = all;
    for (const animation of animations) animation.pause();
    seek(at);
  }

  bar.addEventListener('click', ({ target }) => {
    const act = target.closest('button')?.dataset.act;
    if (act === 'play') playing ? set(false) : play();
    if (act === 'speed') changeSpeed(target.closest('button'));
    if (act === 'back') step(-1);
    if (act === 'forward') step(1);
  });
  slider.addEventListener('input', () => {
    set(false);
    seek(Number(slider.value));
  });
  slider.addEventListener('keydown', (event) => {
    const way = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key];
    if (way) step(way);
    else if (event.key === ' ') playing ? set(false) : play();
    else return; // Home, End and the page keys work as in any slider
    event.preventDefault();
  });
  host.addEventListener('toggle', ({ target }) => target.matches('details') && load(now), true); // a part that was folded away has its animations only now
  const observer = new IntersectionObserver(
    (entries) => {
      for (const { target, isIntersecting } of entries) inSight[isIntersecting ? 'add' : 'delete'](target);
    },
    { threshold: 0.2 },
  );
  for (const element of seenIn) observer.observe(element);

  return {
    stop: () => set(false),
    /** Shows a run from its start, or its end to people who asked for less motion. */
    start() {
      load(0);
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        set(false);
        seek(end);
      } else set(true);
    },
  };
}

const DARK = {
  '#111827': '#ededed',
  '#374151': '#d4d4d4',
  '#6b7280': '#a8a8a8',
  '#9ca3af': '#9ca3af',
  '#1c1c22': '#1c1c22',
  '#e5e7eb': '#3a3a3a',
  '#1d4ed8': '#7db4ff',
  '#dc2626': '#ff8a8a',
  '#d97706': '#fbb055',
};
/** Gives every color of a picture its color on a dark page. `choose` gets both. */
export const recolor = (svg, choose) =>
  svg
    .replace(/#[0-9a-f]{6}\b/g, (color) => choose(color, DARK[color]))
    .replace(/fill="#fff"/g, `fill="${choose('#fff', 'transparent')}"`)
    .replace(/stroke="#fff"/g, `stroke="${choose('#fff', '#1c1c22')}"`);

/** Gives the pictures the colors of the page, and a player to those that move. Without this, they play on their own. */
export function playPictures() {
  for (const image of document.querySelectorAll('.pic img')) {
    fetch(image.src)
      .then((answer) => (answer.ok ? answer.text() : ''))
      .then(
        (svg) => {
          if (!svg) return;
          const host = document.createElement('span');
          host.className = 'picture';
          host.setAttribute('role', 'img');
          host.setAttribute('aria-label', image.alt);
          // In a shadow root, because the pictures use the same names for their animations
          const root = host.attachShadow({ mode: 'open' });
          const drawing = recolor(svg, (light, dark) => `light-dark(${light},${dark})`).replace(
            /@media ?\(prefers-reduced-motion[^{]*\{[^}]*\}\}/,
            '',
          );
          root.innerHTML = `<style>svg{display:block;width:100%;height:var(--picture-height,auto)}</style>${drawing}`;
          const pic = image.closest('.pic');
          const bar = pic.querySelector('.player') ?? pic.nextElementSibling; // it is in the page already, so that nothing moves
          (image.closest('picture') ?? image).replaceWith(host);
          if (!svg.includes('@keyframes')) return;
          player({ host, root, bar, name: image.alt }).start();
        },
        () => {},
      ); // not loaded: the picture stays as it was
  }
}
