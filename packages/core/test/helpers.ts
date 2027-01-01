import { expect } from 'vitest';
import { FlowError } from '../src/index.ts';

export const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
export const boom = () => {
  throw new Error('boom');
};
/** The error that a flow rejects with. */
export const failure = async (promise: Promise<unknown>): Promise<FlowError> => {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(FlowError);
  return error as FlowError;
};
