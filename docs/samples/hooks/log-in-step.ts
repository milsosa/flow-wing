import { flow, logTo, type FlowScope, type Logger, type Scope } from '@flow-wing/core';
import { openTelemetry } from '@flow-wing/otel';

interface Order {
  id: number;
}
interface Services {
  payments: { charge(order: Order): Promise<{ code: number }> };
  log: { info(data: object, text: string): void };
}

export const logInStep = async (order: Order, context: Services, console: Logger) => {
  // #region
  const chargeCard = async (order: Order, { context }: Scope<Services>) => {
    const answer = await context.payments.charge(order);
    context.log.info({ orderId: order.id, paymentCode: answer.code }, 'charged');
  };
  // #endregion
  const placeOrder = flow('placeOrder', (order: Order, { run }: FlowScope<Services>) => run(chargeCard, order));

  // #region
  await placeOrder(order, { context, hooks: [logTo(console), openTelemetry()] }); // one hook, or several
  // #endregion
};
