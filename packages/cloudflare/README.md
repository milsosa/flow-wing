# @flow-wing/cloudflare

Runs [flow-wing](https://github.com/milsosa/flow-wing) flows on Cloudflare Workflows, saving each step so a run carries on after a crash.

```bash
npm install flow-wing@beta @flow-wing/cloudflare@beta
```

```ts
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { cloudflare } from '@flow-wing/cloudflare';

export class OrderWorkflow extends WorkflowEntrypoint<Env, Order> {
  async run(event: WorkflowEvent<Order>, step: WorkflowStep) {
    const context = { db: this.env.DB };
    return placeOrder(event.payload, { context, journal: cloudflare(event, step) });
  }
}
```

See the [saving guide](https://github.com/milsosa/flow-wing/blob/main/docs/saving.md) for what is saved, encrypting outputs, and changing a flow while runs are open.
