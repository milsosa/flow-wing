import { WorkflowEntrypoint } from 'cloudflare:workers';
import type { WorkflowEvent, WorkflowStep } from 'cloudflare:workers';
import { cloudflare } from 'flow-wing/cloudflare';
import { runFlow, type AppSettings, type Start } from '../../shared/run-flow.ts';

interface Env extends AppSettings {
  ORDER: Workflow<Start>;
}

export class Order extends WorkflowEntrypoint<Env, Start> {
  override run({ payload }: WorkflowEvent<Start>, step: WorkflowStep) {
    return runFlow(payload, this.env, cloudflare(step), { anyOrder: true });
  }
}

export default {
  async fetch(request: Request, env: Env) {
    const { pathname } = new URL(request.url);
    if (pathname === '/ready') return new Response('ok');
    const run = (await request.json()) as Start;
    if (pathname === '/start') {
      await env.ORDER.create({ id: run.id, params: run });
      return Response.json(null);
    }
    const instance = await env.ORDER.get(run.id);
    if (pathname === '/wake') {
      await instance.sendEvent({ type: 'wake', payload: null });
      return Response.json(null);
    }
    if (pathname === '/cancel') {
      await instance.terminate();
      return Response.json(null);
    }
    const { status, output, error } = await instance.status();
    if (status === 'complete') return Response.json({ output });
    if (status === 'errored') return Response.json({ error: error?.message });
    return Response.json(status === 'terminated' ? { error: 'cancelled' } : null);
  },
};
