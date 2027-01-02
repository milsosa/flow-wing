// Gives the scripts a flow-wing whose runs are recorded: when one imports `flow-wing`, it gets library.ts. Loaded with --import.
import { registerHooks } from 'node:module';

const library = new URL('library.ts', import.meta.url).href;
let parentURL: string | undefined; // the first file that asked, so that the real library comes from its repository

registerHooks({
  resolve(specifier, context, next) {
    if (specifier !== '@flow-wing/core') return next(specifier, context);
    if (context.parentURL === library) return next(specifier, { ...context, parentURL: parentURL ?? repository() });
    parentURL ??= context.parentURL;
    return { url: library, shortCircuit: true };
  },
});

/** record.ts loads the library before the script, and runs at the top of the repository. */
function repository() {
  return `file://${process.cwd()}/package.json`;
}
