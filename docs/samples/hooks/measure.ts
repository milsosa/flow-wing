import type { Hook } from '@flow-wing/core';

interface Histogram {
  observe(labels: { step: string; ok: string }, seconds: number): void;
}
type Settings = { name: string; help: string; labelNames: ('step' | 'ok')[] };

/** `Histogram` comes from prom-client. */
export const measureWith = (Histogram: new (settings: Settings) => Histogram) => {
  // #region
  const duration = new Histogram({ name: 'step_seconds', help: 'How long a step took', labelNames: ['step', 'ok'] });

  const measure: Hook = {
    onEnd: ({ path }, { ok, ms }) => duration.observe({ step: path.join('.'), ok: String(ok) }, ms / 1000),
  };
  // #endregion
  return measure;
};
