// The demos run the real library and the services that they show, but on the time of src/browser/clock.js instead of real timers
import { join } from 'node:path';
import { repository } from './repository.js';

const clock = join(import.meta.dirname, 'src/browser/clock.js');
const library = join(repository, 'packages/core/src');
const services = join(import.meta.dirname, 'demo-code');

export const demoClock = () => ({
  name: 'demo-clock',
  enforce: 'pre',
  transform(code, id) {
    if (id.startsWith(library))
      return { code: `import { clearTimeout, performance, setTimeout } from '${clock}';\n${code}`, map: null };
    if (id.startsWith(services) && !id.includes('?'))
      return {
        code: code.replace(
          "import { setTimeout as sleep } from 'node:timers/promises';",
          `import { sleep } from '${clock}';`,
        ),
        map: null,
      };
  },
});
