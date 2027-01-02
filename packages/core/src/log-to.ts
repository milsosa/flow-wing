import { messageOf } from './errors.ts';
import type { FlowError } from './errors.ts';
import type { Hook } from './types/hooks.ts';

/** Anything with these two methods, such as `console` or a pino logger. */
export interface Logger {
  info(message: string): void;
  error(message: string): void;
}

/**
 * Hooks that log a line when a step ends: how it ended, where it sits, and how long it took.
 * A failure is one `error` line, from the step that failed. The steps around it are `info` lines, and so is a failure that
 * `asResult` turned into a value.
 * Inputs and outputs are not logged, because they may be private.
 * @example const runner = createRunner({ hooks: logTo(console) })
 */
export function logTo(logger: Logger): Hook {
  const loggedFailures = new WeakSet<object>();
  return {
    onEnd: ({ path, signal }, result) => {
      const line = (outcome: string) => `${outcome.padEnd(9)} ${path.join(' > ')} (${Math.round(result.ms)} ms)`;
      if (result.ok) return logger.info(line('ok'));
      if (signal.aborted) return logger.info(line('cancelled'));

      const { error, handled } = result;
      if (handled) return logger.info(`${line('handled')}: ${messageOf(error.cause)}`);
      const failedInside = error.path.length > path.length;
      if (failedInside && loggedFailures.has(identityOf(error))) return logger.info(line('failed'));
      loggedFailures.add(identityOf(error));
      // Not logged yet when it failed around a step, such as while it waited for a lock.
      logger.error(`${line('failed')}: ${failedInside ? error.message : messageOf(error.cause)}`);
    },
  };
}

/** What stays the same when the error is wrapped again. Each call of a step has a path of its own, also when it throws a string. */
const identityOf = ({ cause, path }: FlowError) => (cause instanceof Error ? cause : path);
