// Puts the files of docs/samples into the README and the guides. A comment above a code block names its file.
// Shown is what stands between `// #region` and `// #endregion`, or the whole file. The rest are its stand-ins.
import { readFileSync } from 'node:fs';

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

export const guides = [
  'README.md',
  ...['from-plain-code', 'steps', 'failures', 'hooks', 'running', 'extending', 'saving', 'migration'].map(
    (name) => `docs/${name}.md`,
  ),
];

/** The part of a sample that readers see. */
export const shown = (code: string) => {
  const regions = [...code.matchAll(/^( *)\/\/ #region\n(.*?)^ *\/\/ #endregion$/gms)];
  const parts = regions.map(([, indent, part = '']) => part.replace(new RegExp(`^${indent}`, 'gm'), ''));
  return parts.length ? parts.join('\n') : code;
};

/** The text of a guide, with its samples as they are now. */
export const fill = (guide: string) =>
  read(guide).replace(
    /(<!-- (docs\/samples\/\S+) -->\n\n```\w*\n).*?^```$/gms,
    (_, start: string, path: string) => `${start}${shown(read(path))}\`\`\``,
  );
