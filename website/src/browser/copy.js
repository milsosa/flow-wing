// The copy button above a file
document.addEventListener('click', async ({ target }) => {
  const button = target.closest('.copy');
  if (!button || button.textContent !== 'Copy') return; // it still says how the last one went
  const code = button.closest('.code').querySelector('code');
  const copied = await navigator.clipboard.writeText(code.textContent).then(
    () => true,
    () => {
      // Not allowed here, such as in a frame: select the code, and try the older way
      getSelection().selectAllChildren(code);
      return document.execCommand('copy');
    },
  );
  const label = button.ariaLabel;
  button.textContent = button.ariaLabel = copied ? 'Copied' : 'Selected';
  setTimeout(() => {
    button.textContent = 'Copy';
    button.ariaLabel = label;
  }, 2000);
});
