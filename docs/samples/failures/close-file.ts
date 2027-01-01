import { flow } from 'flow-wing';

interface Services {
  openFile: (path: string) => AsyncDisposable;
  importRows: (file: AsyncDisposable) => number;
}

export const closeFile = ({ openFile, importRows }: Services) => {
  // #region
  const importFile = flow('importFile', async (path: string, { run }) => {
    await using file = await run(openFile, path); // closed when the flow ends, whether it worked or not
    return run(importRows, file);
  });
  // #endregion
  return importFile;
};
