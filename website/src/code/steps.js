// Finds the lines of each step, so that a demo can mark them while it runs

/** The code without its layout and comments, and the line of each character that is left. */
function squash(code) {
  const text = [];
  const lines = [];
  const plain = code.replace(/\/\*.*?\*\/|(?<=^|\s)\/\/.*?$/gms, (note) => note.replace(/[^\n]/g, ' '));
  let line = 0;
  for (let at = 0; at < plain.length; at++) {
    if (plain[at] === '\n') line++;
    if (/\s/.test(plain[at]) || (plain[at] === ',' && /^,\s*[)\]}]/.test(plain.slice(at, at + 200)))) continue;
    text.push(plain[at]);
    lines.push(line);
  }
  return { text: text.join(''), lines };
}
/** Finds the code of each step in the code that is shown, whose lines are broken in other places than in its file. */
export function linesOfSteps(shown, codeOfSteps) {
  const { text, lines } = squash(shown);
  return Object.fromEntries(
    Object.entries(codeOfSteps).map(([from, [before, step]]) => {
      const wanted = squash(step).text;
      const earlier = squash(before).text.split(wanted).length - 1;
      let at = -1;
      for (let count = 0; count <= earlier; count++) at = text.indexOf(wanted, at + 1);
      if (at < 0)
        throw new Error(`This step isn't in the code that is shown. Is its file formatted with Prettier?\n${step}`);
      return [from, [lines[at], lines[at + wanted.length - 1]]];
    }),
  );
}
