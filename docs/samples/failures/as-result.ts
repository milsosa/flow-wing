import { asResult, each, type FlowScope } from '@flow-wing/core';

export const inviteAll = async (run: FlowScope['run'], guests: string[], sendInvite: (guest: string) => string) => {
  // #region
  const results = await run(each(asResult(sendInvite)), guests);
  const invited = results.filter(({ ok }) => ok); // each one is { ok: true, value } or { ok: false, error }
  // #endregion
  return { results, invited };
};
