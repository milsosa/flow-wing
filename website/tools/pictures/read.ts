// Reads flows from their code with the TypeScript compiler. It follows names through variables, objects, helper functions and
// files. Nothing runs. What the code alone can't tell becomes a `gap`, which the picture shows.
import ts from 'typescript';
import { dirname, relative, resolve } from 'node:path';

export interface Place {
  file: string;
  from: number;
  to: number;
}
export interface Options {
  timeout?: string;
  tries?: string;
}
export interface Undo {
  name: string;
  key: string;
  body?: Node[];
  place?: Place;
  options: Options;
}
export interface StepNode {
  type: 'step';
  name: string;
  key: string;
  place: Place;
  code?: Place;
  options: Options;
  marks: string[];
  each?: string;
  handled?: 'all' | 'some';
  undo?: Undo;
  body?: Node[];
  isFlow?: boolean;
}
export interface Way {
  label: string;
  body: Node[];
  ends?: 'returns' | 'fails';
}
export type Node =
  | StepNode
  | { type: 'together'; label: string; ways: Way[]; place: Place }
  | { type: 'choice'; question: string; ways: Way[]; place: Place }
  | { type: 'loop'; label: string; body: Node[]; place: Place }
  | { type: 'inline'; body: Node[]; place: Place }
  | { type: 'end'; how: 'returns' | 'fails'; text: string; place: Place }
  | { type: 'gap'; text: string; place: Place };
export interface FlowPicture {
  name: string;
  place: Place;
  everyStep: string;
  body: Node[];
}

/** What is known while reading the inside of one flow. */
interface Ctx {
  path: string; // the path of the flow around, as hooks report it
  defaults: Options; // what `createFlow` set for every step
  known: Map<ts.Symbol, { expr: ts.Expression; ctx: Ctx }>; // what a helper function was called with
  inside: ts.Node[]; // the functions being read, so that one that calls itself ends
}
/** What `run` was given, without the wrappers around it. */
interface Found {
  name: string;
  fn?: ts.Node;
  code?: ts.Node;
  flow?: { call: ts.CallExpression; defaults?: Options };
  each?: { options?: ts.Expression; inner: Found };
  handled?: boolean;
  own: Options;
  ctx: Ctx;
  undo?: { found: Found; options?: ts.Expression };
  gap?: string;
  oneOf?: { question: string; ways: { label: string; found: Found }[] };
}

const unwrap = (e: ts.Node): ts.Node =>
  ts.isParenthesizedExpression(e) || ts.isAsExpression(e) || ts.isNonNullExpression(e) || ts.isSatisfiesExpression(e)
    ? unwrap(e.expression)
    : e;
const short = (text: string, max = 46) => {
  const t = text.replace(/\s+/g, ' ').trim();
  return t.length > max ? `${t.slice(0, max - 1)}…` : t;
};
const isFn = (
  n: ts.Node,
): n is ts.ArrowFunction | ts.FunctionExpression | ts.FunctionDeclaration | ts.MethodDeclaration =>
  ts.isArrowFunction(n) || ts.isFunctionExpression(n) || ts.isFunctionDeclaration(n) || ts.isMethodDeclaration(n);

export function makeReader(files: string[], configFile: string) {
  const config = ts.parseJsonConfigFileContent(
    ts.readConfigFile(configFile, ts.sys.readFile).config,
    ts.sys,
    dirname(configFile),
  );
  const program = ts.createProgram(
    files.map((f) => resolve(f)),
    config.options,
  );
  const checker = program.getTypeChecker();
  const root = dirname(resolve(configFile));
  const place = (n: ts.Node): Place => {
    const source = n.getSourceFile();
    return { file: relative(root, source.fileName), from: n.getStart(), to: n.getEnd() };
  };

  const symbolOf = (n: ts.Node) => {
    let s =
      ts.isShorthandPropertyAssignment(n.parent) && n.parent.name === n
        ? checker.getShorthandAssignmentValueSymbol(n.parent)
        : checker.getSymbolAtLocation(n);
    if (s && s.flags & ts.SymbolFlags.Alias) s = checker.getAliasedSymbol(s);
    return s;
  };
  const typeName = (n: ts.Node) => {
    const t = checker.getTypeAtLocation(n);
    return (t.aliasSymbol ?? t.symbol)?.name;
  };
  const isRun = (n: ts.Node) => typeName(n) === 'Run';
  /** Whether a call is to this function of the library, such as `each`. */
  const libraryName = (callee: ts.Node) => {
    const s = symbolOf(ts.isPropertyAccessExpression(callee) ? callee.name : callee);
    const file = s?.declarations?.[0]?.getSourceFile().fileName ?? '';
    return s &&
      ['flow', 'createFlow', 'each', 'asResult', 'named', 'withUndo'].includes(s.name) &&
      /(steps\/[\w-]+|\/flow|flow-wing\/dist\/.*)\.(d\.)?ts$/.test(file)
      ? s.name
      : undefined;
  };

  /** The expression that a name stands for: through variables, imports, object properties and the arguments of helpers. */
  function follow(expr: ts.Node, ctx: Ctx, depth = 0): { node: ts.Node; ctx: Ctx; name?: string } {
    const e = unwrap(expr);
    if (depth > 20) return { node: e, ctx };
    const name = ts.isIdentifier(e) ? e : ts.isPropertyAccessExpression(e) ? e.name : undefined;
    if (!name) return { node: e, ctx };
    const symbol = symbolOf(name);
    const given = symbol && ctx.known.get(symbol);
    if (given) return { name: name.text, ...follow(given.expr, given.ctx, depth + 1) };
    const d = symbol?.valueDeclaration ?? symbol?.declarations?.[0];
    if (!d) return { node: e, ctx, name: name.text };
    if (ts.isVariableDeclaration(d) && d.initializer) {
      if (!(ts.getCombinedNodeFlags(d) & ts.NodeFlags.Const)) return { node: e, ctx, name: name.text };
      const next = follow(d.initializer, ctx, depth + 1);
      // JavaScript names a function after the variable that it was first put into
      return { ...next, name: next.name ?? (ts.isIdentifier(d.name) ? d.name.text : name.text) };
    }
    if (ts.isPropertyAssignment(d)) {
      const next = follow(d.initializer, ctx, depth + 1);
      return { ...next, name: next.name ?? d.name.getText() };
    }
    if (ts.isShorthandPropertyAssignment(d)) {
      const s = checker.getShorthandAssignmentValueSymbol(d);
      const v = s?.valueDeclaration;
      if (v && ts.isVariableDeclaration(v) && v.initializer)
        return { name: name.text, ...follow(v.initializer, ctx, depth + 1) };
      if (v && isFn(v)) return { node: v, ctx, name: name.text };
    }
    if (
      ts.isBindingElement(d) &&
      ts.isObjectBindingPattern(d.parent) &&
      ts.isVariableDeclaration(d.parent.parent) &&
      d.parent.parent.initializer
    ) {
      const from = follow(d.parent.parent.initializer, ctx, depth + 1);
      const property = (d.propertyName ?? d.name).getText();
      if (ts.isObjectLiteralExpression(from.node)) {
        const found = from.node.properties.find((p) => p.name?.getText() === property);
        if (found && ts.isPropertyAssignment(found))
          return { name: property, ...follow(found.initializer, from.ctx, depth + 1) };
        if (found && ts.isShorthandPropertyAssignment(found))
          return { name: property, ...follow(found.name, from.ctx, depth + 1) };
      }
    }
    if (isFn(d)) {
      // An overload or a type has no body
      const body = symbol?.declarations?.find((x) => isFn(x) && x.body);
      return { node: body ?? d, ctx, name: name.text };
    }
    return { node: e, ctx, name: name.text };
  }

  const constant = (expr: ts.Node, ctx: Ctx): number | false | undefined => {
    const { node } = follow(expr, ctx);
    if (ts.isNumericLiteral(node)) return Number(node.text.replaceAll('_', ''));
    if (node.kind === ts.SyntaxKind.FalseKeyword) return false;
    if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) {
      const [a, b] = [constant(node.left, ctx), constant(node.right, ctx)];
      return typeof a === 'number' && typeof b === 'number' ? a * b : undefined;
    }
    return undefined;
  };
  const time = (ms: number) =>
    ms < 1000
      ? `${ms} ms`
      : ms < 120_000
        ? `${ms / 1000} s`
        : ms < 7_200_000
          ? `${ms / 60_000} min`
          : `${ms / 3_600_000} h`;
  /** `timeout` and `retry` in words. An empty text means that an option is turned off. */
  function optionsOf(expr: ts.Node | undefined, ctx: Ctx): Options & { concurrency?: string } {
    if (!expr) return {};
    const { node, ctx: at } = follow(expr, ctx);
    if (!ts.isObjectLiteralExpression(node)) return {};
    const out: Options & { concurrency?: string } = {};
    for (const p of node.properties) {
      if (ts.isSpreadAssignment(p)) {
        Object.assign(out, optionsOf(p.expression, at));
        continue;
      }
      const value = ts.isPropertyAssignment(p)
        ? p.initializer
        : ts.isShorthandPropertyAssignment(p)
          ? p.name
          : undefined;
      if (!value || !p.name) continue;
      const key = p.name.getText();
      const number = constant(value, at);
      if (key === 'timeout') out.timeout = number === false ? '' : number === undefined ? 'a time limit' : time(number);
      if (key === 'concurrency') out.concurrency = typeof number === 'number' ? `${number} at once` : 'a few at once';
      if (key === 'retry') {
        const retry = follow(value, at);
        const attempts =
          ts.isObjectLiteralExpression(retry.node) &&
          retry.node.properties.find((x) => x.name?.getText() === 'attempts');
        const count =
          attempts && ts.isPropertyAssignment(attempts) ? constant(attempts.initializer, retry.ctx) : undefined;
        out.tries = number === false ? '' : count ? (count === 1 ? '' : `${count} tries`) : 'several tries';
      }
    }
    return out;
  }
  const inWords = ({ timeout, tries }: Options) =>
    tries && timeout ? `${tries}, ${timeout} each` : tries ? `up to ${tries}` : timeout ? `${timeout} at most` : '';

  /** What `createFlow` was given, if this `flow` comes from it. `undefined` for the library's own `flow`. */
  function flowMaker(callee: ts.Node, ctx: Ctx): { defaults?: Options } | undefined {
    if (libraryName(callee) === 'flow') return {};
    const { node, ctx: at } = follow(callee, ctx);
    if (ts.isCallExpression(node) && libraryName(node.expression) === 'createFlow')
      return { defaults: optionsOf(node.arguments[0], at) };
    return typeName(callee) === 'MakeFlow' ? {} : undefined;
  }

  /** Finds the step that an expression stands for. */
  function findStep(expr: ts.Node, ctx: Ctx): Found {
    const { node, ctx: at, name } = follow(expr, ctx);
    const plain = { own: {}, ctx: at };
    if (isFn(node)) return { ...plain, name: node.name?.getText() ?? name ?? 'step', fn: node, code: node };
    if (ts.isConditionalExpression(node))
      return {
        ...plain,
        name: short(node.getText()),
        oneOf: {
          question: node.condition.getText(),
          ways: [
            { label: 'yes', found: findStep(node.whenTrue, at) },
            { label: 'no', found: findStep(node.whenFalse, at) },
          ],
        },
      };
    if (ts.isElementAccessExpression(node)) {
      const key = node.argumentExpression;
      const table = follow(node.expression, at);
      const entries: { label: string; value: ts.Node }[] = ts.isObjectLiteralExpression(table.node)
        ? table.node.properties.flatMap((p) =>
            ts.isPropertyAssignment(p)
              ? [{ label: p.name.getText(), value: p.initializer }]
              : ts.isShorthandPropertyAssignment(p)
                ? [{ label: p.name.text, value: p.name }]
                : [],
          )
        : ts.isArrayLiteralExpression(table.node)
          ? table.node.elements.map((value, i) => ({ label: String(i), value }))
          : [];
      if (entries.length) {
        const found = entries.map(({ label, value }) => ({ label, found: findStep(value, table.ctx) }));
        const exact =
          ts.isStringLiteralLike(key) || ts.isNumericLiteral(key)
            ? found.find(({ label }) => label === key.text)
            : undefined;
        return (
          exact?.found ?? { ...plain, name: short(node.getText()), oneOf: { question: key.getText(), ways: found } }
        );
      }
      return { ...plain, name: short(node.getText(), 30), gap: 'picked while it runs' };
    }
    if (ts.isIdentifier(node)) {
      // A `let` can hold any step that is put into it somewhere
      const symbol = symbolOf(node);
      const d = symbol?.valueDeclaration;
      if (d && ts.isVariableDeclaration(d)) {
        const values: ts.Expression[] = d.initializer ? [d.initializer] : [];
        const look = (n: ts.Node): void => {
          if (
            ts.isBinaryExpression(n) &&
            n.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
            symbolOf(n.left) === symbol
          )
            values.push(n.right);
          ts.forEachChild(n, look);
        };
        look(d.getSourceFile());
        const ways = values.map((v) => findStep(v, at)).map((found) => ({ label: '', found }));
        if (ways.length === 1) return ways[0]!.found;
        if (ways.length) return { ...plain, name: node.text, oneOf: { question: `which ${node.text}`, ways } };
      }
    }
    if (ts.isCallExpression(node)) {
      const [first, second, third] = node.arguments;
      const library = libraryName(node.expression);
      if (library === 'each') {
        const inner = findStep(first!, at);
        return { ...plain, name: 'each', code: inner.code, each: { inner, options: second } };
      }
      if (library === 'asResult') return { ...findStep(first!, at), handled: true };
      if (library === 'named')
        return {
          ...findStep(second!, at),
          name: ts.isStringLiteralLike(first!) ? first.text : short(first!.getText()),
        };
      if (library === 'withUndo')
        return { ...findStep(first!, at), undo: { found: findStep(second!, at), options: third } };
      const maker = flowMaker(node.expression, at);
      if (maker) {
        const fn = findStep(second!, at);
        return {
          ...plain,
          name: ts.isStringLiteralLike(first!) ? first.text : short(first!.getText()),
          fn: fn.fn,
          code: node,
          own: optionsOf(third, at),
          flow: { call: node, defaults: maker.defaults },
          ctx: fn.ctx,
        };
      }
      // A helper that makes a step: read what it returns
      const helper = follow(node.expression, at);
      if (isFn(helper.node) && helper.node.body && !at.inside.includes(helper.node)) {
        const result = ts.isBlock(helper.node.body)
          ? helper.node.body.statements.find(ts.isReturnStatement)?.expression
          : helper.node.body;
        if (result) {
          const inner = withArguments(helper.node, node.arguments, at, helper.ctx);
          const found = findStep(result, inner);
          if (!found.gap) return found.fn && !found.flow && found.name === 'step' && name ? { ...found, name } : found;
        }
      }
      return {
        ...plain,
        name: name ?? short(node.getText(), 30),
        gap: `made by ${short(node.expression.getText(), 20)}`,
      };
    }
    // Given from outside: a parameter, a service. Its name is known, its code isn't needed
    if (name) return { ...plain, name };
    return { ...plain, name: short(node.getText(), 30), gap: 'picked while it runs' };
  }

  /** Reads the inside of a helper knowing what it was called with. */
  function withArguments(fn: ts.SignatureDeclaration, args: readonly ts.Expression[], from: Ctx, base: Ctx): Ctx {
    const known = new Map(base.known);
    fn.parameters.forEach((p, i) => {
      if (ts.isIdentifier(p.name) && args[i]) {
        const s = symbolOf(p.name);
        if (s) known.set(s, { expr: args[i]!, ctx: from });
      } else if (ts.isObjectBindingPattern(p.name) && args[i]) {
        const given = follow(args[i]!, from);
        for (const e of p.name.elements) {
          const s = symbolOf(e.name);
          const key = (e.propertyName ?? e.name).getText();
          const property = ts.isObjectLiteralExpression(given.node)
            ? given.node.properties.find((x) => x.name?.getText() === key)
            : undefined;
          const value =
            property &&
            (ts.isPropertyAssignment(property)
              ? property.initializer
              : ts.isShorthandPropertyAssignment(property)
                ? property.name
                : undefined);
          if (s && value && symbolOf(value) !== s) known.set(s, { expr: value, ctx: given.ctx });
        }
      }
    });
    return { ...from, known, inside: [...from.inside, fn] };
  }

  function insideFlow(found: Found, path: string, outer: Options): Node[] | undefined {
    if (!found.flow || !found.fn || !isFn(found.fn) || !found.fn.body) return undefined;
    const defaults = found.flow.defaults ?? outer;
    if (found.ctx.inside.includes(found.fn))
      return [{ type: 'gap', text: `${found.name} starts again`, place: place(found.flow.call) }];
    return tidy(
      walkBody(found.fn.body, { path, defaults, known: found.ctx.known, inside: [...found.ctx.inside, found.fn] }),
    );
  }

  /** The line and column of a call of `run`, as an error's stack shows them, so that a recorded run can be matched. */
  const siteOf = (n: ts.Node) => {
    if (!ts.isCallExpression(n) || !isRun(unwrap(n.expression))) return '';
    const callee = unwrap(n.expression);
    const { line, character } = n
      .getSourceFile()
      .getLineAndCharacterOfPosition((ts.isPropertyAccessExpression(callee) ? callee.name : callee).getStart());
    return `@${line + 1}:${character + 1}`;
  };

  function toNode(
    found: Found,
    label: string,
    at: ts.Node,
    options: ts.Expression | undefined,
    ctx: Ctx,
    marks: string[] = [],
  ): Node {
    if (found.oneOf) {
      const ways = found.oneOf.ways.map((w) => ({
        label: w.label,
        body: [
          toNode(
            { ...w.found, handled: w.found.handled || found.handled, undo: w.found.undo ?? found.undo },
            label && w.found.name,
            at,
            options,
            ctx,
            marks,
          ),
        ],
      }));
      return { type: 'choice', question: found.oneOf.question, ways, place: place(at) };
    }
    const site = label === '[]' ? '' : siteOf(at);
    const key = `${ctx.path}>${label}${site}`;
    const given = optionsOf(options, ctx);
    const base = { type: 'step' as const, place: place(at), marks };
    if (found.each) {
      const perItem = optionsOf(found.each.options, found.ctx);
      const inner = toNode(found.each.inner, '[]', at, undefined, { ...ctx, path: key }, marks);
      const each = `for every item${perItem.concurrency ? `, ${perItem.concurrency}` : ''}`;
      if (inner.type !== 'step') return { type: 'loop', label: each, body: [inner], place: place(at) };
      const { concurrency: _, ...itemOptions } = perItem;
      return {
        ...inner,
        each,
        options: { ...inner.options, ...itemOptions },
        handled: found.handled ? 'all' : inner.handled,
        marks: [...inner.marks, ...(inWords(given) ? [`${inWords(given)} for all items`] : [])],
      };
    }
    const undoDefaults = ctx.defaults;
    return {
      ...base,
      name: found.name,
      key,
      code: found.code && place(found.code),
      options: { ...found.own, ...given },
      isFlow: !!found.flow,
      handled: found.handled ? 'all' : undefined,
      body: insideFlow(found, key, ctx.defaults),
      undo: found.undo && {
        name: found.undo.found.name,
        key: `${ctx.path}>undo ${label}${site}`,
        place: found.undo.found.code && place(found.undo.found.code),
        options: optionsOf(found.undo.options, found.ctx),
        body: insideFlow(found.undo.found, `${ctx.path}>undo ${label}${site}`, undoDefaults),
      },
      marks: found.gap ? [...marks, found.gap] : marks,
    };
  }

  // ---- The order in which code runs ----

  function walkBody(body: ts.ConciseBody, ctx: Ctx): Node[] {
    return ts.isBlock(body) ? walkStatements(body.statements, ctx) : walk(body, ctx);
  }

  const mentions = (n: ts.Node, symbols: Set<ts.Symbol>): boolean => {
    let found = false;
    const look = (x: ts.Node): void => {
      if (ts.isIdentifier(x)) {
        const s = symbolOf(x);
        if (s && symbols.has(s)) found = true;
      }
      if (!found) ts.forEachChild(x, look);
    };
    look(n);
    return found;
  };
  /** `const a = run(x)` without `await` starts a step, and the code goes on until it waits for it. */
  const startsWithoutWaiting = (s: ts.Statement) =>
    ts.isVariableStatement(s) &&
    s.declarationList.declarations.length === 1 &&
    !!s.declarationList.declarations[0]!.initializer &&
    ts.isCallExpression(unwrap(s.declarationList.declarations[0]!.initializer!)) &&
    isRun((unwrap(s.declarationList.declarations[0]!.initializer!) as ts.CallExpression).expression)
      ? s.declarationList.declarations[0]!
      : undefined;

  function walkStatements(statements: readonly ts.Statement[], ctx: Ctx): Node[] {
    const out: Node[] = [];
    let open: { symbols: Set<ts.Symbol>; ways: Way[]; meanwhile: Node[]; place: Place } | undefined;
    const close = () => {
      if (!open) return;
      const ways = [...open.ways, ...(tidy([...open.meanwhile]).length ? [{ label: '', body: open.meanwhile }] : [])];
      if (ways.length === 1) out.push(...ways[0]!.body);
      else out.push({ type: 'together', label: 'at the same time', ways, place: open.place });
      open = undefined;
    };
    for (const s of statements) {
      const started = startsWithoutWaiting(s);
      if (open && !started && mentions(s, open.symbols)) close();
      if (started) {
        open ??= { symbols: new Set(), ways: [], meanwhile: [], place: place(s) };
        const symbol = symbolOf(started.name);
        if (symbol) open.symbols.add(symbol);
        open.ways.push({ label: '', body: walk(started.initializer!, ctx, true) });
      } else (open ? open.meanwhile : out).push(...walk(s, ctx));
    }
    close();
    return out;
  }

  const choice = (n: ts.Node, question: string, ways: Way[]): Node => ({
    type: 'choice',
    question,
    ways,
    place: place(n),
  });

  function walk(n: ts.Node | undefined, ctx: Ctx, waited = false): Node[] {
    if (!n) return [];
    if (ts.isBlock(n)) return walkStatements(n.statements, ctx);
    if (ts.isIfStatement(n))
      return [
        ...walk(n.expression, ctx),
        choice(n, n.expression.getText(), [
          { label: 'yes', body: walk(n.thenStatement, ctx) },
          { label: 'no', body: walk(n.elseStatement, ctx) },
        ]),
      ];
    if (ts.isConditionalExpression(n))
      return [
        ...walk(n.condition, ctx),
        choice(n, n.condition.getText(), [
          { label: 'yes', body: walk(n.whenTrue, ctx, waited) },
          { label: 'no', body: walk(n.whenFalse, ctx, waited) },
        ]),
      ];
    if (ts.isBinaryExpression(n)) {
      const op = n.operatorToken.kind;
      const left = n.left.getText();
      const right = () => walk(n.right, ctx, waited);
      if (op === ts.SyntaxKind.AmpersandAmpersandToken)
        return [
          ...walk(n.left, ctx),
          choice(n, left, [
            { label: 'yes', body: right() },
            { label: 'no', body: [] },
          ]),
        ];
      if (op === ts.SyntaxKind.BarBarToken)
        return [
          ...walk(n.left, ctx),
          choice(n, left, [
            { label: 'yes', body: [] },
            { label: 'no', body: right() },
          ]),
        ];
      if (op === ts.SyntaxKind.QuestionQuestionToken)
        return [
          ...walk(n.left, ctx),
          choice(n, ts.isIdentifier(unwrap(n.left)) ? `${left} exists?` : 'a value exists?', [
            { label: 'yes', body: [] },
            { label: 'no', body: right() },
          ]),
        ];
      return [...walk(n.left, ctx), ...walk(n.right, ctx)];
    }
    if (ts.isSwitchStatement(n)) {
      const ways: Way[] = [];
      let label: string[] = [];
      for (const c of n.caseBlock.clauses) {
        label.push(ts.isCaseClause(c) ? plainText(c.expression) : 'otherwise');
        if (c.statements.length) {
          ways.push({
            label: label.join(' or '),
            body: walkStatements(
              c.statements.filter((s) => !ts.isBreakStatement(s)),
              ctx,
            ),
          });
          label = [];
        }
      }
      if (!n.caseBlock.clauses.some(ts.isDefaultClause)) ways.push({ label: 'otherwise', body: [] });
      return [...walk(n.expression, ctx), choice(n, n.expression.getText(), ways)];
    }
    if (ts.isForOfStatement(n))
      return [
        ...walk(n.expression, ctx),
        loop(
          n,
          `for each ${short(n.initializer.getText().replace(/^(const|let|var) /, ''), 20)} of ${short(n.expression.getText(), 24)}`,
          walk(n.statement, ctx),
        ),
      ];
    if (ts.isForInStatement(n))
      return [loop(n, `for each key of ${short(n.expression.getText(), 24)}`, walk(n.statement, ctx))];
    if (ts.isForStatement(n))
      return [
        ...walk(n.initializer, ctx),
        loop(n, n.condition ? `while ${short(n.condition.getText())}` : 'again and again', [
          ...walk(n.condition, ctx),
          ...walk(n.statement, ctx),
          ...walk(n.incrementor, ctx),
        ]),
      ];
    if (ts.isWhileStatement(n))
      return [
        loop(n, `while ${short(n.expression.getText())}`, [...walk(n.expression, ctx), ...walk(n.statement, ctx)]),
      ];
    if (ts.isDoStatement(n))
      return [
        loop(n, `again while ${short(n.expression.getText())}`, [
          ...walk(n.statement, ctx),
          ...walk(n.expression, ctx),
        ]),
      ];
    if (ts.isTryStatement(n))
      return [
        ...rescue(n, walk(n.tryBlock, ctx), n.catchClause && tidy(walk(n.catchClause.block, ctx), true)),
        ...walk(n.finallyBlock, ctx),
      ];
    if (ts.isReturnStatement(n))
      return [...walk(n.expression, ctx, true), { type: 'end', how: 'returns', text: '', place: place(n) }];
    if (ts.isThrowStatement(n)) {
      const e = unwrap(n.expression);
      const first = ts.isNewExpression(e) ? e.arguments?.[0] : undefined;
      return [
        ...walk(n.expression, ctx),
        { type: 'end', how: 'fails', text: first && ts.isStringLiteralLike(first) ? first.text : '', place: place(n) },
      ];
    }
    if (ts.isAwaitExpression(n)) return walk(n.expression, ctx, true);
    if (ts.isCallExpression(n)) return walkCall(n, ctx, waited);
    if (isFn(n) || ts.isTypeNode(n)) return []; // only read where it is called
    if (ts.isVariableDeclarationList(n) && (n.flags & ts.NodeFlags.AwaitUsing) === ts.NodeFlags.AwaitUsing) {
      const inner = n.declarations.flatMap((d) => walk(d.initializer, ctx));
      const last = inner.at(-1);
      if (last?.type === 'step') last.marks.push('closed at the end');
      return inner;
    }
    const out: Node[] = [];
    ts.forEachChild(n, (c) => void out.push(...walk(c, ctx, ts.isParenthesizedExpression(n) && waited)));
    return out;
  }

  const loop = (n: ts.Node, label: string, body: Node[]): Node => ({ type: 'loop', label, body, place: place(n) });

  /** What `catch` does with a failure. */
  function rescue(n: ts.Node, body: Node[], handler: Node[] | undefined): Node[] {
    if (!handler) return body;
    const last = handler.at(-1);
    const steps = (nodes: Node[]): boolean =>
      nodes.some(
        (x) =>
          x.type === 'step' ||
          x.type === 'gap' ||
          ('body' in x && !!x.body && steps(x.body)) ||
          ('ways' in x && x.ways.some((w) => steps(w.body))),
      );
    if (steps(handler)) {
      const way = { label: 'if it fails', body: handler };
      const at = [...body];
      const returned = at.at(-1)?.type === 'end' ? [at.pop()!] : [];
      return [
        ...at,
        {
          type: 'choice',
          question: 'did it work?',
          ways: [
            { label: 'yes', body: returned },
            { ...way, label: 'no' },
          ],
          place: place(n),
        },
      ];
    }
    if (last?.type === 'end' && last.how === 'fails' && handler.length === 1) return body; // thrown again
    const canFail = JSON.stringify(handler).includes('"how":"fails"');
    const mark = (nodes: Node[]): void =>
      nodes.forEach((x) => {
        if (x.type === 'step') x.handled = canFail ? 'some' : 'all';
        else if ('ways' in x) x.ways.forEach((w) => mark(w.body));
        else if ('body' in x) mark(x.body);
      });
    mark(body);
    return body;
  }

  const callbacks = new Set(['map', 'flatMap', 'forEach', 'filter', 'some', 'every', 'find', 'reduce']);

  function walkCall(n: ts.CallExpression, ctx: Ctx, waited: boolean): Node[] {
    const callee = unwrap(n.expression);
    const [first, second, third] = n.arguments;
    if (isRun(callee) && first) {
      const found = findStep(first, ctx);
      // Passing the promise on is fine. A statement of its own is not waited for
      const lost = !waited && ts.isExpressionStatement(n.parent);
      const before = second ? walk(second, ctx) : [];
      return [...before, toNode(found, found.name, n, third, ctx, lost ? ['not waited for'] : [])];
    }
    if (ts.isPropertyAccessExpression(callee)) {
      const method = callee.name.text;
      if (ts.isIdentifier(callee.expression) && callee.expression.text === 'Promise' && first) {
        const label = {
          all: 'at the same time',
          allSettled: 'at the same time',
          race: 'at the same time, the first one counts',
          any: 'at the same time, the first that works counts',
        }[method];
        const list = follow(first, ctx).node;
        if (label && ts.isArrayLiteralExpression(list)) {
          const ways = list.elements.map((e) => ({ label: '', body: walk(e, ctx, true) })).filter((w) => w.body.length);
          if (method === 'allSettled')
            rescue(
              n,
              ways.flatMap((w) => w.body),
              [],
            );
          return ways.length > 1 ? [{ type: 'together', label, ways, place: place(n) }] : (ways[0]?.body ?? []);
        }
      }
      const matched = walkMatch(n, ctx, waited);
      if (matched) return matched;
      if (callbacks.has(method) && first) {
        const fn = follow(first, ctx);
        if (isFn(fn.node) && fn.node.body) {
          const inner = tidy(walkBody(fn.node.body, { ...ctx, inside: [...ctx.inside, fn.node] }));
          if (inner.length) {
            const atOnce = !ts.isAwaitExpression(n.parent) || method === 'map';
            return [
              ...walk(callee.expression, ctx),
              loop(n, `for each of ${short(callee.expression.getText(), 24)}${atOnce ? ', all at once' : ''}`, inner),
            ];
          }
        }
      }
    }
    const before = [
      ...(ts.isPropertyAccessExpression(callee) ? walk(callee.expression, ctx) : []),
      ...n.arguments.flatMap((a) => walk(a, ctx)),
    ];
    // A flow called like a function, without `run`
    if (typeName(callee) === 'Flow') {
      const found = findStep(callee, ctx);
      const options = second && follow(second, ctx).node;
      const samePath =
        options &&
        ts.isObjectLiteralExpression(options) &&
        options.properties.some((p) => p.name?.getText() === 'path');
      return [
        ...before,
        toNode(
          found,
          found.name,
          n,
          undefined,
          samePath ? { ...ctx, defaults: {} } : { ...ctx, path: '', defaults: {} },
          ['a run of its own'],
        ),
      ];
    }
    // A helper: read its code too, with what it was given
    const helper = follow(callee, ctx);
    const inProject =
      !helper.node.getSourceFile().fileName.includes('node_modules') && !helper.node.getSourceFile().isDeclarationFile;
    if (isFn(helper.node) && helper.node.body && inProject && !libraryName(callee)) {
      if (ctx.inside.includes(helper.node)) return before;
      const inner = tidy(walkBody(helper.node.body, withArguments(helper.node, n.arguments, ctx, helper.ctx)));
      return inner.length ? [...before, { type: 'inline', body: inner, place: place(n) }] : before;
    }
    if (n.arguments.some((a) => isRun(a) || typeName(a) === 'FlowScope'))
      return [
        ...before,
        { type: 'gap', text: `${short(callee.getText(), 24)} may run steps, but its code isn't here`, place: place(n) },
      ];
    // Functions that somebody else calls, such as in `limit(() => run(step))`
    const passed = n.arguments.flatMap((a) => {
      const fn = unwrap(a);
      return isFn(fn) && fn.body ? tidy(walkBody(fn.body, { ...ctx, inside: [...ctx.inside, fn] })) : [];
    });
    return passed.length
      ? [
          ...before,
          { type: 'loop', label: `${short(callee.getText(), 24)} decides when`, body: passed, place: place(n) },
        ]
      : before;
  }

  /** `match(value).with(pattern, handler)…` of ts-pattern. */
  function walkMatch(n: ts.CallExpression, ctx: Ctx, waited: boolean): Node[] | undefined {
    const links: { method: string; args: readonly ts.Expression[] }[] = [];
    let at: ts.Node = n;
    while (ts.isCallExpression(at) && ts.isPropertyAccessExpression(at.expression)) {
      links.unshift({ method: at.expression.name.text, args: at.arguments });
      at = unwrap(at.expression.expression);
    }
    if (!ts.isCallExpression(at) || at.expression.getText() !== 'match' || !links.some((l) => l.method === 'with'))
      return undefined;
    const handle = (fn: ts.Expression) => {
      const f = follow(fn, ctx);
      return isFn(f.node) && f.node.body
        ? tidy(walkBody(f.node.body, { ...ctx, inside: [...ctx.inside, f.node] }), true).filter(
            (x, i, all) => !(x.type === 'end' && x.how === 'returns' && i === all.length - 1),
          )
        : [];
    };
    const ways: Way[] = [];
    for (const { method, args } of links) {
      if (method === 'with')
        ways.push({
          label: args
            .slice(0, -1)
            .map((p) => patternText(p))
            .join(' or '),
          body: handle(args.at(-1)!),
        });
      if (method === 'when') ways.push({ label: short(args[0]!.getText(), 30), body: handle(args[1]!) });
      if (method === 'otherwise') ways.push({ label: 'otherwise', body: handle(args[0]!) });
    }
    // When all patterns look at the same property, that is the question
    const first = /^(.+?) is /.exec(ways[0]?.label ?? '')?.[1];
    const shared = first && ways.every((w) => w.label === 'otherwise' || w.label.startsWith(`${first} is `));
    if (shared) ways.forEach((w) => (w.label = w.label.replaceAll(`${first} is `, '')));
    return [
      ...walk(at.arguments[0], ctx),
      choice(
        n,
        shared
          ? `${first}?`
          : ts.isIdentifier(unwrap(at.arguments[0]!))
            ? at.arguments[0]!.getText()
            : 'what came back?',
        ways,
      ),
    ];
  }

  const plainText = (e: ts.Node): string => (ts.isStringLiteralLike(e) ? e.text : short(e.getText(), 26));
  /** `{ payment: { type: 'card' } }` becomes "type is card". */
  function patternText(e: ts.Node, key = ''): string {
    const n = unwrap(e);
    const is = key ? `${key} is ` : '';
    if (ts.isObjectLiteralExpression(n))
      return (
        n.properties
          .map((p) =>
            ts.isPropertyAssignment(p) ? patternText(p.initializer, p.name.getText()) : short(p.getText(), 20),
          )
          .join(', ') || 'anything'
      );
    if (n.kind === ts.SyntaxKind.TrueKeyword) return key === 'ok' ? 'it worked' : `${is}yes`;
    if (n.kind === ts.SyntaxKind.FalseKeyword) return key === 'ok' ? 'it failed' : `${is}no`;
    if (ts.isCallExpression(n)) {
      const name = n.expression.getText().replace(/^P\./, '');
      const arg = n.arguments[0] ? plainText(n.arguments[0]) : '';
      const words: Record<string, string> = {
        'number.gt': 'over',
        'number.gte': 'at least',
        'number.lt': 'under',
        'number.lte': 'at most',
      };
      if (name === 'instanceOf') return `${is}${arg}`;
      if (words[name]) return `${key} ${words[name]} ${arg}`;
    }
    if (n.getText() === 'P._' || n.getText() === 'P.any') return key ? `any ${key}` : 'anything';
    return `${is}${plainText(n)}`;
  }

  /** Leaves out choices that change no step, and puts what follows an early `return` into the other way. */
  function tidy(nodes: Node[], keepEnds = false): Node[] {
    const hasStep = (list: Node[]): boolean =>
      list.some(
        (x) =>
          x.type === 'step' ||
          x.type === 'gap' ||
          x.type === 'together' ||
          (x.type === 'end' && x.how === 'fails') ||
          ('ways' in x && x.ways.some((w) => hasStep(w.body))) ||
          (x.type !== 'choice' && 'body' in x && !!x.body && hasStep(x.body)),
      );
    const endOf = (list: Node[]): Way['ends'] => {
      const l = list.at(-1);
      return l?.type === 'end'
        ? l.how
        : l?.type === 'choice' && l.ways.every((w) => w.ends)
          ? l.ways.some((w) => w.ends === 'returns')
            ? 'returns'
            : 'fails'
          : undefined;
    };
    const out: Node[] = [];
    for (let i = 0; i < nodes.length; i++) {
      const x = nodes[i]!;
      if (x.type === 'choice') {
        const rest = nodes.slice(i + 1);
        let ways = x.ways.map((w) => ({ ...w, body: tidy(w.body, true) })).map((w) => ({ ...w, ends: endOf(w.body) }));
        const returns = ways.some((w) => w.ends === 'returns');
        const goOn = ways.filter((w) => !w.ends);
        const restMatters = hasStep(rest);
        if (returns && goOn.length && restMatters) {
          ways = ways
            .map((w) => (w.ends ? w : { ...w, body: tidy([...w.body, ...structuredClone(rest)], true) }))
            .map((w) => ({ ...w, ends: endOf(w.body) }));
          out.push({ ...x, ways: straightFirst(ways, x.question) });
          return out;
        }
        if (ways.some((w) => hasStep(w.body))) out.push({ ...x, ways: straightFirst(ways, x.question) });
        else if (keepEnds && ways.some((w) => w.ends)) out.push({ ...x, ways });
        if (ways.every((w) => w.ends)) return out;
        continue;
      }
      if (x.type === 'together') {
        const ways = x.ways.map((w) => ({ ...w, body: tidy(w.body) })).filter((w) => w.body.length);
        if (ways.length > 1) out.push({ ...x, ways });
        else out.push(...(ways[0]?.body ?? []));
        continue;
      }
      if (x.type === 'loop' || x.type === 'inline') {
        const body = tidy(x.body);
        if (body.length) out.push({ ...x, body });
        continue;
      }
      if (x.type === 'end') {
        if (x.how === 'fails' || keepEnds) out.push(x);
        return out;
      }
      out.push(x);
    }
    return out;
  }
  /** A yes or no keeps the way that goes on in the middle line. */
  const straightFirst = (ways: Way[], question: string) => {
    const [a, b] = ways;
    if (ways.length !== 2 || !a || !b || question === 'did it work?') return ways;
    const swap = a.ends ? !b.ends || b.body.length > a.body.length : !b.ends && !a.body.length;
    return swap ? [b, a] : ways;
  };

  /** Every flow in these files, in the order of the code. */
  function flows(): FlowPicture[] {
    const out: FlowPicture[] = [];
    for (const file of files) {
      const source = program.getSourceFile(resolve(file))!;
      const look = (n: ts.Node): void => {
        const empty: Ctx = { path: '', defaults: {}, known: new Map(), inside: [] };
        if (ts.isCallExpression(n) && flowMaker(n.expression, empty)) {
          const found = findStep(n, empty);
          const body = insideFlow(found, `>${found.name}`, {});
          if (body)
            out.push({ name: found.name, place: place(n), everyStep: inWords(found.flow?.defaults ?? {}), body });
        }
        ts.forEachChild(n, look);
      };
      look(source);
    }
    return out;
  }
  return { flows, source: (file: string) => program.getSourceFile(resolve(root, file))!.text, inWords };
}
