/**
 * Lets one caller at a time hold a name. It has the shape of the native `navigator.locks`, so that one fits too.
 * To share locks between servers, write one of these around a database.
 */
export interface Locks {
  /** Waits for the lock, calls `work`, and frees the lock once `work` has ended. `signal` stops the waiting. */
  request<Out>(name: string, options: { signal: AbortSignal }, work: (lock: HeldLock) => Promise<Out>): Promise<Out>;
}

export interface HeldLock {
  readonly name: string;
  /** Aborted when the lock was lost before the work ended, for example because the connection to the database broke. */
  readonly signal?: AbortSignal;
}
