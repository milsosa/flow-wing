import { flow } from '@flow-wing/core';

interface Services {
  openFile: (path: string) => AsyncDisposable;
  importRows: (file: AsyncDisposable) => Promise<number>;
}

export const closeFile = ({ openFile, importRows }: Services) => {
  // #region
  const importFile = flow('importFile', async (path: string, { run }) => {
    await using file = await run(openFile, path); // closed when the flow ends, whether it worked or not
    return await run(importRows, file); // without `await`, the file closes before its rows are imported
  });
  // #endregion
  return importFile;
};
