// Stands for the module that only exists on Cloudflare, with the parts that the sample uses
export interface WorkflowEvent<Params> {
  payload: Readonly<Params>;
  instanceId: string;
}
export interface WorkflowStep {
  do<T>(name: string, work: () => Promise<T>): Promise<T>;
}
export abstract class WorkflowEntrypoint<Env, Params> {
  protected env: Env;
  constructor(_: unknown, env: Env) {
    this.env = env;
  }
  abstract run(event: WorkflowEvent<Params>, step: WorkflowStep): Promise<unknown>;
}
