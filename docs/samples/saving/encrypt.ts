import { withCodec, type Codec, type Flow } from '@flow-wing/core';
import { cloudflare } from '@flow-wing/cloudflare';

export const runEncrypted = async <Context>(
  placeOrder: Flow<number, void, Context>,
  order: number,
  context: Context,
  event: Parameters<typeof cloudflare>[0],
  step: Parameters<typeof cloudflare>[1],
  key: Parameters<typeof crypto.subtle.encrypt>[1],
) => {
  // #region
  const encryption: Codec = {
    async encode(value) {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const text = new TextEncoder().encode(JSON.stringify(value));
      const secret = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, text);
      return Buffer.concat([iv, new Uint8Array(secret)]).toString('base64');
    },
    async decode(payload) {
      const bytes = Buffer.from(String(payload), 'base64');
      const text = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12) }, key, bytes.subarray(12));
      return JSON.parse(new TextDecoder().decode(text));
    },
  };

  await placeOrder(order, { context, journal: withCodec(cloudflare(event, step), encryption) });
  // #endregion
};
