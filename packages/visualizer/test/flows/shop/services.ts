// Stand-ins for the services: each answers after a while, or fails if the order says so.
export interface Order {
  readonly id: string;
  readonly items: readonly string[];
  readonly payBy: 'card' | 'wallet' | 'invoice';
  readonly country: string;
  readonly voucher?: string;
  readonly gift?: boolean;
  /** What a service answers instead, by the name of the step. */
  readonly trouble?: Readonly<Record<string, string>>;
}

const asked = new Map<string, number>();

/** Waits for the service. An answer that starts with "once: " only fails the first time. */
export async function ask(order: Order, step: string, ms = 20) {
  await new Promise((done) => setTimeout(done, ms));
  const trouble = order.trouble?.[step];
  const times = (asked.get(`${order.id} ${step}`) ?? 0) + 1;
  asked.set(`${order.id} ${step}`, times);
  if (trouble?.startsWith('once: ') ? times === 1 : trouble) throw new Error(trouble!.replace('once: ', ''));
}
