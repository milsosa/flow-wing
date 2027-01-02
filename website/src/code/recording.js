/** The code of a demo without the lines that only record it for the site, and without the comment that says so. */
export const withoutRecording = (code) =>
  code.replace(/^\/\/ [^\n]*record\.ts(.*?)\n\n/s, '').replace(/^.*\/\/ only to record\n/gm, '');
