// Reads the code of a demo: where its names are defined, and where its functions are called
import { basename, posix } from 'node:path';
import ts from 'typescript';
import { slug } from './slug.js';

const parse = (code) => ts.createSourceFile('file.ts', code, ts.ScriptTarget.Latest, true);
/** The line where a file defines a name, as a declaration or as a method. */
function lineOfName(code, name) {
  const source = parse(code);
  const find = (node) =>
    node.name?.getText() === name && !ts.isImportSpecifier(node) && !ts.isBindingElement(node)
      ? node
      : ts.forEachChild(node, find);
  const found = find(source);
  return found && source.getLineAndCharacterOfPosition(found.getStart()).line;
}
/** Where the names come from that `file` takes from the other files: by an import, or out of what an imported function returns. */
export function linksOf(file, files) {
  const links = new Map();
  const add = (name, path) => {
    const other = files.find((one) => one.path === path);
    const line = other && lineOfName(other.code, name);
    if (line !== undefined) links.set(name, { file: slug(basename(path)), line });
    return other;
  };
  const source = parse(file.code);
  const from = new Map(); // the file of each imported name
  for (const { importClause, moduleSpecifier } of source.statements.filter(ts.isImportDeclaration)) {
    if (!moduleSpecifier.text.startsWith('.') || importClause?.isTypeOnly) continue;
    const path = posix.join(posix.dirname(file.path), moduleSpecifier.text);
    for (const { name, isTypeOnly } of importClause?.namedBindings?.elements ?? [])
      if (!isTypeOnly && add(name.text, path)) from.set(name.text, path);
  }
  const makers = new Map(); // what an imported function returned: its file
  for (const { name, initializer } of source.statements
    .filter(ts.isVariableStatement)
    .flatMap(({ declarationList }) => [...declarationList.declarations])) {
    const path = from.get(initializer?.expression?.getText()) ?? makers.get(initializer?.getText());
    if (!path) continue;
    if (ts.isIdentifier(name)) makers.set(name.text, path);
    else for (const { name: part } of name.elements) add(part.getText(), path);
  }
  return links;
}

/** The lines of each call to one of these functions, by the name of the function. */
export function linesOfCalls(code, names) {
  const source = parse(code);
  const found = {};
  const lineOf = (at) => source.getLineAndCharacterOfPosition(at).line;
  const visit = (node) => {
    if (ts.isCallExpression(node) && names.includes(node.expression.getText())) {
      const name = node.expression.getText();
      const [from, to] = [lineOf(node.getStart()), lineOf(node.end)];
      found[name] = [Math.min(from, found[name]?.[0] ?? from), Math.max(to, found[name]?.[1] ?? to)];
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}
