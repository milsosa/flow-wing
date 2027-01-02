// A scanner, a file storage and a database. Made-up servers answer here.
import type { Scope } from '@flow-wing/core';

export interface Photo {
  id: string;
  bytes: ArrayBuffer;
}

const call = async (method: string, path: string, signal: AbortSignal, body?: ArrayBuffer) => {
  const answer = await fetch(`${process.env.SERVICES}/${path}`, { method, signal, body: body ?? null });
  if (answer.status >= 500) throw new Error('no connection');
  return answer.ok;
};

export const isAllowed = ({ id, bytes }: Photo, { signal }: Scope) => call('POST', `scanner/${id}`, signal, bytes);
export const uploadFile = ({ id, bytes }: Photo, { signal }: Scope) => call('PUT', `storage/${id}`, signal, bytes);
export const deleteFile = ({ id }: Photo, { signal }: Scope) => call('DELETE', `storage/${id}`, signal);
export const insertRecord = ({ id }: Photo, { signal }: Scope) => call('PUT', `database/${id}`, signal);
export const deleteRecord = ({ id }: Photo, { signal }: Scope) => call('DELETE', `database/${id}`, signal);
