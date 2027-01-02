import type { Journal } from './types/flow.ts';

/** Turns what a journal saves into something else and back, such as to encrypt it. Both can be async, to ask a key service. */
export interface Codec {
  encode(value: unknown): Promise<Uint8Array | string> | Uint8Array | string;
  decode(payload: Uint8Array | string): Promise<unknown> | unknown;
}

/**
 * Puts a codec between a run and its journal, so that the platform only sees what `encode` returns: outputs and errors alike. The
 * names of the steps stay readable, and the new journal keeps the `id` of the one inside.
 * @example await placeOrder(order, { context, journal: withCodec(cloudflare(event, step), encryption) })
 */
export const withCodec = (journal: Journal, codec: Codec): Journal => ({
  id: journal.id,
  async record(step, work) {
    const payload = await journal.record(step, async () => codec.encode(await work()));
    return codec.decode(trustPayload(payload));
  },
});

/** The journal gives back what `encode` returned. */
const trustPayload = (payload: unknown) => payload as Uint8Array | string;
