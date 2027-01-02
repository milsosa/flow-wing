// The flows in a file as data for a picture, the code of each of their steps, and which parts of the file are about flows.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { makeReader } from '../pictures/read.ts';
import type { FlowPicture, Node, Place } from '../pictures/read.ts';

/** The code of a step, and all the code before it, by where the step starts in its file. */
export type CodeOfSteps = Record<number, [before: string, step: string]>;

const childrenOf = (node: Node): Node[] =>
  node.type === 'step'
    ? [...(node.body ?? []), ...(node.undo?.body ?? [])]
    : 'ways' in node
      ? node.ways.flatMap(({ body }) => body)
      : 'body' in node
        ? node.body
        : [];
const allOf = (nodes: Node[]): Node[] => nodes.flatMap((node) => [node, ...allOf(childrenOf(node))]);

interface Reading {
  /** The flow that calls the others comes first. */
  flows: FlowPicture[];
  codeOfSteps: CodeOfSteps;
  /** The names of what makes up the flows: the flows themselves, their steps, and what flow-wing makes, such as a runner. */
  parts: string[];
}

export function readFlows(repository: string, file: string): Reading {
  const flows = makeReader([join(repository, file)], join(repository, 'tsconfig.json'))
    .flows()
    .filter(({ place }) => place.file === file);
  const called = new Set(
    flows.flatMap(({ body }) =>
      allOf(body).flatMap((node) => (node.type === 'step' ? [node.name, node.undo?.name] : [])),
    ),
  );
  flows.sort((a, b) => Number(called.has(a.name)) - Number(called.has(b.name)));

  const source = readFileSync(join(repository, file), 'utf8');
  const steps = flows.flatMap(({ body }) => allOf(body)).filter(({ place }) => place.file === file);
  return {
    flows,
    codeOfSteps: Object.fromEntries(
      steps.map(({ place: { from, to } }) => [from, [source.slice(0, from), source.slice(from, to)]]),
    ),
    parts: partsOf(
      source,
      [...flows.map(({ place }) => place), ...flows.flatMap(({ body }) => allOf(body)).flatMap(placesOf)].filter(
        (place) => place.file === file,
      ),
    ),
  };
}

/** Where a step is called, and where its function and its undo are. */
const placesOf = (node: Node): Place[] =>
  node.type === 'step'
    ? [node.place, node.code, node.undo?.place].filter((place) => place !== undefined)
    : [node.place];

/** The names of the declarations that hold one of these places, or call something from flow-wing. */
function partsOf(source: string, places: Place[]): string[] {
  const { statements } = ts.createSourceFile('file.ts', source, ts.ScriptTarget.Latest, true);
  const imported = new Set(
    statements
      .filter(ts.isImportDeclaration)
      .filter((one) => (one.moduleSpecifier as ts.StringLiteral).text === '@flow-wing/core')
      .flatMap(
        ({ importClause }) =>
          (importClause?.namedBindings as ts.NamedImports | undefined)?.elements.map(({ name }) => name.text) ?? [],
      ),
  );
  const callsLibrary = (node: ts.Node): boolean =>
    (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && imported.has(node.expression.text)) ||
    !!ts.forEachChild(node, callsLibrary);
  return statements
    .filter((one) => callsLibrary(one) || places.some(({ from, to }) => one.getStart() <= from && to <= one.end))
    .flatMap(namesIn);
}

/** The names that a statement at the top of a file declares. */
export function namesIn(statement: ts.Statement): string[] {
  if (ts.isVariableStatement(statement))
    return statement.declarationList.declarations.map(({ name }) => name.getText());
  const { name } = statement as { name?: ts.Identifier };
  return name ? [name.text] : [];
}
