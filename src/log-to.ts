import type { FlowError } from './errors.ts';
import { handledError } from './internal/handled.ts';
import type { Hooks } from './types/hooks.ts';

/** Anything with these two methods, such as `console` or a pino logger. */
export interface Logger {
  info(message: string): void;
  error(message: string): void;
}

/**
 * Hooks that log a line when a step ends: how it ended, where it sits, and how long it took.
 * A failure is one `error` line, from the step that failed. The steps around it are `info` lines, and so is a failure that
 * `attempt` turned into a value.
 * Inputs and outputs are not logged, because they may be private.
 * @example await placeOrder(order, { hooks: logTo(console) })
 */
export function logTo(logger: Logger): Hooks {
  return {
    onEnd: ({ path, signal }, result) => {
      const line = (outcome: string) => `${outcome.padEnd(9)} ${path.join(' > ')} (${Math.round(result.ms)} ms)`;
      if (result.ok) {
        const handled = handledError(result.value, path);
        return logger.info(handled ? `${line('handled')}: ${reason(handled)}` : line('ok'));
      }
      if (signal.aborted) return logger.info(line('cancelled'));

      const { error } = result;
      if (error.path.length > path.length) return logger.info(line('failed'));
      logger.error(`${line('failed')}: ${reason(error)}`);
    },
  };
}

const reason = ({ cause }: FlowError) => (cause instanceof Error ? cause.message : String(cause));
