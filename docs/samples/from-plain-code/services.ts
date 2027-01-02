export interface Order {
  id: string;
  items: { name: string; price: number }[];
}
export interface Payment {
  /** Chosen by the shop, so that it can refund this charge and no other. */
  id?: string;
  orderId: string;
  total: number;
}
/** The code that the shop has already. */
export interface Services {
  reserveStock: (id: string, items: Order['items'], signal?: AbortSignal) => Promise<void>;
  releaseStock: (id: string) => Promise<void>;
  chargeCard: (payment: Payment) => Promise<void>;
  refundCard: (id: string) => Promise<void>;
  shipParcel: (order: Order) => Promise<void>;
}

export const priceOf = (items: Order['items']) => items.reduce((sum, { price }) => sum + price, 0);

export const threeTimes = async <Out>(work: () => Promise<Out>): Promise<Out> => {
  for (let tries = 1; ; tries++) {
    try {
      return await work();
    } catch (error) {
      if (tries === 3) throw error;
    }
  }
};
