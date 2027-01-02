// Shows that a picture goes on at the right: it gets the class `goes-on` until it is scrolled to its end.
for (const place of document.querySelectorAll('.pic.scroll, .flow-picture')) {
  const update = () => place.classList.toggle('goes-on', place.scrollWidth - place.clientWidth - place.scrollLeft > 4);
  place.addEventListener('scroll', update, { passive: true });
  new ResizeObserver(update).observe(place);
  new MutationObserver(update).observe(place, { childList: true, subtree: true }); // what is in it is drawn later
}
