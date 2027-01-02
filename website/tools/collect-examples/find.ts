// Finds the example scripts, and reads what each says about itself.
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface Example {
  /** `signup` for examples/signup.ts, and `orders` for examples/orders/demo.ts. */
  name: string;
  title: string;
  about: string;
  /** What to run with Node, from the top of the repository. */
  script: string;
  files: { path: string; code: string }[];
  /** The path of the README in the folder of the example, if it has one. */
  readme?: string;
}

/** Says what is wrong with an example, in words for whoever wrote it. */
export class ExampleError extends Error {
  constructor(script: string, problem: string) {
    super(`${script}: ${problem}`);
  }
}

/** An example is a file in `examples/`, or a folder in it with a `demo.ts`. The shortest comes first, and folders come last. */
export function findExamples(repository: string): Example[] {
  const at = (path: string) => join(repository, path);
  const scriptsIn = (folder: string) =>
    readdirSync(at(folder))
      .filter((file) => file.endsWith('.ts'))
      .map((file) => `${folder}/${file}`);
  const describe = (name: string, script: string, paths: string[], readme?: string): Example => {
    const files = paths.map((path) => ({ path, code: readFileSync(at(path), 'utf8') }));
    return {
      name,
      script,
      files,
      ...openingComment(script, files.find(({ path }) => path === script)!.code),
      ...(readme && { readme }),
    };
  };

  const single = scriptsIn('examples').map((script) =>
    describe(script.slice('examples/'.length, -'.ts'.length), script, [script]),
  );
  const folders = readdirSync(at('examples'), { withFileTypes: true })
    .filter((entry) => entry.isDirectory() && entry.name !== 'test')
    .map(({ name }) => {
      const folder = `examples/${name}`;
      const script = `${folder}/demo.ts`;
      if (!existsSync(at(script)))
        throw new ExampleError(folder, 'this folder needs a demo.ts, which runs the example.');
      return describe(
        name,
        script,
        scriptsIn(folder),
        existsSync(at(`${folder}/README.md`)) ? `${folder}/README.md` : undefined,
      );
    });
  const length = ({ files }: Example) => files.reduce((sum, { code }) => sum + code.length, 0);
  return [single, folders].flatMap((group) => group.sort((a, b) => length(a) - length(b)));
}

/** The comment that a script starts with: a line with its title, an empty one, and what it shows. */
function openingComment(script: string, code: string) {
  const lines = (/^(?:\/\/.*\n)+/.exec(code)?.[0] ?? '')
    .trimEnd()
    .split('\n')
    .map((line) => line.replace(/^\/\/ ?/, ''));
  const [title = '', empty, ...rest] = lines;
  const about = rest
    .filter((line) => !line.startsWith('Run it:'))
    .join('\n')
    .trim();
  if (!title || empty || !about)
    throw new ExampleError(
      script,
      'it has to start with a comment: a line with its title, an empty line, and then what it shows.',
    );
  return { title, about };
}
