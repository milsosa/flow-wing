// Runs the code that a demo shows. `import trip from './trip.ts?as-function'` gives a function that runs the whole file: it gets what the
// file imports, and returns what the file defines. So the page brings its own services and hooks, and runs the file again for each case.
import { readFileSync } from 'node:fs';
import ts from 'typescript';

const QUERY = '?as-function';

const importedNames = ({ importClause }) =>
  (importClause?.namedBindings?.elements ?? []).filter(({ isTypeOnly }) => !isTypeOnly).map(({ name }) => name.text);
const definedNames = ({ declarationList }) =>
  declarationList.declarations.flatMap(({ name }) => (ts.isIdentifier(name) ? [name.text] : []));

function asFunction(code) {
  const { statements } = ts.createSourceFile('file.ts', code, ts.ScriptTarget.Latest, true);
  const imports = statements.filter(ts.isImportDeclaration);
  const names = statements.filter(ts.isVariableStatement).flatMap(definedNames);
  const body = statements
    .filter((one) => !imports.includes(one))
    .map((one) => one.getFullText())
    .join('');
  const whole = `export default async function ({ ${[...imports.flatMap(importedNames), 'console'].join(', ')} }) {${body}\nreturn { ${names.join(', ')} };\n}`;
  return ts.transpile(whole, { target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext });
}

export const fileAsFunction = () => ({
  name: 'file-as-function',
  enforce: 'pre',
  async resolveId(id, importer) {
    if (!id.endsWith(QUERY)) return undefined;
    const file = await this.resolve(id.slice(0, -QUERY.length), importer);
    return `\0${file.id}${QUERY}.js`; // the .ts is gone: it is JavaScript from here on
  },
  load(id) {
    if (!id.endsWith(`${QUERY}.js`)) return undefined;
    const file = id.slice(1, -`${QUERY}.js`.length);
    this.addWatchFile(file);
    return asFunction(readFileSync(file, 'utf8'));
  },
});
