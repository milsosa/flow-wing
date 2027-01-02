import { createFlow, withUndo } from '@flow-wing/core';
import { deleteFile, deleteRecord, insertRecord, isAllowed, uploadFile, type Photo } from './services.ts';

const flow = createFlow({ timeout: 2000, retry: { attempts: 3 } });

const storeFile = withUndo(uploadFile, deleteFile);
const saveRecord = withUndo(insertRecord, deleteRecord);

export const addPhoto = flow('addPhoto', async (photo: Photo, { run }) => {
  if (!(await run(isAllowed, photo))) return false;
  await run(storeFile, photo, { timeout: 10_000 });
  await run(saveRecord, photo);
  return true;
});
