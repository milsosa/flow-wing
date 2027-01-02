// Reads the flows of the website's own demos: src/browser/flows/ for the pages, and steps.json beside the code of each demo.
// The example scripts have tools/collect-examples/ instead. npm run flows
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { readFlows } from '../collect-examples/read-flows.ts';

const website = join(import.meta.dirname, '../..');
const DEMOS = {
  trip: 'demo-code/trip/trip.ts',
  invoice: 'demo-code/invoice/invoice.ts',
  'photo-upload': 'demo-code/photo-upload/add-photo.ts',
  crash: 'demo-code/crash/shop.ts',
};

for (const [name, file] of Object.entries(DEMOS)) {
  const { flows, ...code } = readFlows(website, file);
  writeFileSync(
    join(website, 'src/browser/flows', `${name}.js`),
    `// Made by tools/pictures/build.ts from ${file}\nexport const flows = ${JSON.stringify(flows)};\n`,
  );
  writeFileSync(join(website, dirname(file), 'steps.json'), JSON.stringify(code));
}
