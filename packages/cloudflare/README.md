# @flow-wing/cloudflare

Runs [flow-wing](https://github.com/milsosa/flow-wing) flows on Cloudflare Workflows, saving each step so a run carries on after a crash.

```bash
npm install flow-wing @flow-wing/cloudflare
```

```ts
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { cloudflare } from '@flow-wing/cloudflare';

export class OrderWorkflow extends WorkflowEntrypoint<Env, Order> {
  async run({ payload }: WorkflowEvent<Order>, step: WorkflowStep) {
    const context = { db: this.env.DB };
    return placeOrder(payload, { context, journal: cloudflare(step) });
  }
}
```

See the [saving guide](https://github.com/milsosa/flow-wing/blob/main/docs/saving.md) for what is saved, encrypting outputs, and changing a flow while runs are open.
