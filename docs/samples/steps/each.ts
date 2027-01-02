import { each, type FlowScope } from '@flow-wing/core';

export const resizeEach = async (run: FlowScope['run'], files: string[], resize: (file: string) => Promise<string>) => {
  // #region
  const photos = await run(each(resize, { concurrency: 2 }), files); // two at a time. Without it, all at once
  // #endregion
  return photos;
};
