import { expect, it, vi } from 'vitest';
import { flow, withCodec, withUndo } from '../../src/index.ts';
import type { Codec, Journal, Scope } from '../../src/index.ts';
import { failure } from '../helpers.ts';

const newKey = () => crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);

/** As in docs/saving.md. */
const encryptWith = (key: Awaited<ReturnType<typeof newKey>>): Codec => ({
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
});

it('encrypts outputs and errors, and a run carries on with them', async () => {
  const saved = new Map<string, unknown>();
  const journal: Journal = {
    id: 'order-1',
    async record({ name }, work) {
      if (!saved.has(name)) saved.set(name, await work());
      return saved.get(name);
    },
  };
  const loadCard = vi.fn(function loadCard() {
    return { card: '4242' };
  });
  const refund = vi.fn();
  const pay = vi.fn(function pay({ card }: { card: string }) {
    return Promise.reject(new Error(`no funds on ${card}`));
  });
  const f = flow('f', async (_, { run }) => {
    const card = await run(withUndo(loadCard, refund), undefined);
    return run(pay, card);
  });
  const key = await newKey();
  for (let i = 0; i < 2; i++) {
    const { message } = await failure(f(undefined, { journal: withCodec(journal, encryptWith(key)) }));
    expect(message).toContain('no funds on 4242');
  }
  expect([...saved.keys()]).toEqual(['f > Mock', 'f > Mock #2', 'f > undo Mock']);
  for (const payload of saved.values()) expect(payload).toMatch(/^[\w+/]+=*$/);
  for (const step of [loadCard, pay, refund]) expect(step).toHaveBeenCalledOnce();
  expect(pay.mock.calls[0]?.[0]).toEqual({ card: '4242' });

  // Without the right key nothing runs, not even an undo.
  const stranger = withCodec(journal, encryptWith(await newKey()));
  await failure(f(undefined, { journal: stranger }));
  for (const step of [loadCard, pay, refund]) expect(step).toHaveBeenCalledOnce();
});

it('keeps the id of the journal inside', async () => {
  const inner: Journal = { id: 'order-42', record: (_, work) => work() };
  const wrapped = withCodec(inner, encryptWith(await newKey()));
  expect(wrapped.id).toBe('order-42');
  const seen: [string, string][] = [];
  const charge = (_: void, { id, idempotencyKey }: Scope) => void seen.push([id, idempotencyKey]);
  await flow('f', (_, { run }) => run(charge))(undefined, { journal: wrapped });
  expect(seen).toEqual([['order-42', 'order-42 > f > charge']]);
});
