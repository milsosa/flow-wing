import { withUndo, type Scope } from '@flow-wing/core';
export const sendEmail = async (to: string) => `email ${to}`;
export const sendText = async (to: string) => `text ${to}`;
export const saveDraft = withUndo(
  async function saveDraft() {},
  async function deleteDraft() {},
);
export const channels = { email: sendEmail, text: sendText };
export const twice = <I, O>(step: (input: I, scope: Scope) => O) => step;
