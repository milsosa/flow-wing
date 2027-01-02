import { createFlow } from '@flow-wing/core';

/** Every flow of the shop: a second for each call, and three tries. */
export const flow = createFlow({ timeout: 1000, retry: { attempts: 3, delay: 20 } });
