// Runs the samples of a guide as they are printed, with stand-ins for the services. Each guide has a test file here, which
// tests what the text says about its samples. A new sample fails there until it is run too.
// This is JavaScript, because the samples are read from text, so their names have no types.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { match, P } from 'ts-pattern';
import ts from 'typescript';
import { test } from 'vitest';
import * as wing from '../../src/index.ts';

const AsyncFunction = (async () => {}).constructor;

export const read = (doc) => readFileSync(new URL(`../../${doc}`, import.meta.url), 'utf8');

/** The samples of one guide. */
export function samplesOf(doc) {
  const all = [...read(doc).matchAll(/```ts\n(.*?)```/gs)].map(([, code]) => code);
  const used = new Set();

  /** Runs the sample that has `part` in it, with these names around it, and gives back the names it makes. */
  async function sample(part, around = {}, ...gives) {
    const found = all.filter((code) => code.includes(part));
    assert.equal(found.length, 1, `${doc}: ${found.length} samples with ${part}`);
    used.add(found[0]);
    const { outputText } = ts.transpileModule(found[0].replace(/^import .*$/gm, '').replace(/^export /gm, ''), {
      compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, verbatimModuleSyntax: true },
    });
    const names = { ...wing, match, P, ...around };
    return new AsyncFunction(...Object.keys(names), `{${outputText}\nreturn { ${gives} };}`)(...Object.values(names));
  }
  /** The same for a sample that calls `run` without showing the flow around it. */
  const inFlow = (part, around, options, ...gives) =>
    wing.flow('f', (_, { run }) => sample(part, { run, ...around }, ...gives))(undefined, options);
  /** Comes last in a file. `elsewhere` has a part of each sample that another file tests. */
  const testThatAllRan = (elsewhere = []) =>
    test('every sample was run', () => {
      const left = all.filter((code) => !used.has(code) && !elsewhere.some((part) => code.includes(part)));
      assert.deepEqual(left, []);
    });
  return { all, sample, inFlow, testThatAllRan };
}

export const named = (name, work = async () => name) =>
  Object.defineProperty((...given) => work(...given), 'name', { value: name });
export const spy = (name, work = () => name) => {
  const step = named(name, async (...given) => {
    step.calls.push(given[0]);
    return work(...given);
  });
  step.calls = [];
  return step;
};
export const never = (_, { signal }) =>
  new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)));
export const timed = async (work) => {
  const start = Date.now();
  const error = await work().then(
    () => undefined,
    (failure) => failure,
  );
  return { ms: Date.now() - start, error };
};
export const near = (ms, wanted) => assert.ok(ms > wanted - 20 && ms < wanted + 250, `${ms} ms, not ${wanted}`);
export class CardDeclined extends Error {}
export const log = () => {
  const lines = [];
  return {
    lines,
    info: (line) => lines.push(line),
    error: (line) => lines.push(line),
    log: (...line) => lines.push(line.join(' ')),
  };
};
