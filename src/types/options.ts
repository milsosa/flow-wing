/** The options of `all` and `each`. */
export interface ConcurrencyOptions {
  /** How many steps may run at once. Unlimited by default. */
  readonly concurrency?: number;
}
