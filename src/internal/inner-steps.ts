/** The steps that one step calls with `run`. They never outlive it. */
export class InnerSteps {
  private readonly running = new Set<Promise<unknown>>();
  private stop: AbortController | undefined;
  private ended: { readonly reason: unknown } | undefined;
  private readonly parent: AbortSignal;
  private readonly cancel = () => this.stop?.abort(this.parent.reason);

  constructor(parent: AbortSignal) {
    this.parent = parent;
  }

  start<Out>(call: (signal: AbortSignal) => Promise<Out>): Promise<Out> {
    if (!this.stop) {
      this.stop = new AbortController();
      // Like `AbortSignal.any`, but faster.
      if (this.ended) this.stop.abort(this.ended.reason);
      else if (this.parent.aborted) this.cancel();
      else this.parent.addEventListener('abort', this.cancel, { once: true });
    }
    const inner = call(this.stop.signal).finally(() => this.running.delete(inner));
    this.running.add(inner);
    return inner;
  }

  /** Waits for the ones that are still running, and returns the first error among them. */
  async firstError(): Promise<unknown> {
    const settled = await Promise.allSettled(this.running);
    return settled.find((inner) => inner.status === 'rejected')?.reason;
  }

  /** Cancels the ones that are still running, and waits until they have ended. No other can start any more. */
  async end(reason: unknown) {
    this.ended = { reason };
    if (!this.stop) return;
    this.parent.removeEventListener('abort', this.cancel);
    this.stop.abort(reason);
    await Promise.allSettled(this.running);
  }
}
