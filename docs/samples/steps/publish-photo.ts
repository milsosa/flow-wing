import { flow } from '@flow-wing/core';

interface Photo {
  owner: string;
  isPrivate: boolean;
}
interface Services {
  checkSize: (photo: Photo) => void;
  upload: (photo: Photo) => string;
  createLink: (file: string) => string;
  sendLink: (to: { to: string; link: string }) => void;
}

export const publish = async (photo: Photo, { checkSize, upload, createLink, sendLink }: Services) => {
  // #region
  const publishPhoto = flow('publishPhoto', async (photo: Photo, { run }) => {
    await run(checkSize, photo);
    const file = await run(upload, photo);
    if (photo.isPrivate) return file;

    const link = await run(createLink, file);
    await run(sendLink, { to: photo.owner, link });
    return file;
  });

  const file = await publishPhoto(photo);
  // #endregion
  return file;
};
