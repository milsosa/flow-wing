import { flow, withUndo } from 'flow-wing';

type OnPhoto = (photo: Photo) => void;
interface Photo {
  name: string;
}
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

  const publishPhoto = flow('publishPhoto', async (photo: Photo, { run }) => {
    await run(savePhoto, photo);
    await run(savePreview, photo);
    return run(saveRecord, photo);
  });
  // #endregion
  return publishPhoto;
};
