import { flow } from '@flow-wing/core';

/** Stand for an MCP server and for Zod, with the parts that the sample uses. */
interface Server {
  registerTool(
    name: string,
    options: { description: string; annotations: { destructiveHint: boolean }; inputSchema: object },
    call: (input: { orderId: string }, extra: { signal: AbortSignal }) => Promise<unknown>,
  ): void;
}
interface Zod {
  string(): object;
}

export const offerRefund = (server: Server, z: Zod, refundOrder: (input: { orderId: string }) => string) => {
  // #region
  interface ToolMeta {
    readonly description: string;
    readonly destructive: boolean;
  }

  const describe = ({ meta }: { readonly meta: ToolMeta }) => ({
    description: meta.description,
    annotations: { destructiveHint: meta.destructive },
  });

  const refund = flow('refund', refundOrder, { meta: { description: 'Refunds an order', destructive: true } });

  server.registerTool(
    refund.name,
    { ...describe(refund), inputSchema: { orderId: z.string() } },
    async (input, { signal }) => ({ content: [{ type: 'text', text: await refund(input, { signal }) }] }),
  );
  // #endregion
};
