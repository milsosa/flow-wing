import { flow, withUndo } from '@flow-wing/core';

interface Photo {
  name: string;
}
type OnPhoto = (photo: Photo & { id: string }) => void;
interface Services {
  uploadPhoto: OnPhoto;
  deletePhoto: OnPhoto;
  uploadPreview: OnPhoto;
  deletePreview: OnPhoto;
  saveRecord: OnPhoto;
}

export const undoUploads = (services: Services) => {
  const { uploadPhoto, deletePhoto, uploadPreview, deletePreview, saveRecord } = services;
  // #region
  const savePhoto = withUndo(uploadPhoto, deletePhoto);
  const savePreview = withUndo(uploadPreview, deletePreview, { timeout: 5000, retry: { attempts: 10 } });

  const publishPhoto = flow('publishPhoto', async (photo: Photo, scope) => {
    const { run, idempotencyKey: id } = scope; // `id` is new for each call
    await run(savePhoto, { ...photo, id });
    await run(savePreview, { ...photo, id });
    return run(saveRecord, { ...photo, id });
  });
  // #endregion
  return publishPhoto;
};
