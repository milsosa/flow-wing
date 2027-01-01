#!/usr/bin/env bash
# Installs the packed tarball into an empty project and uses it the way a user would.
# The unit tests run the source, so they cannot notice a package that does not load.
set -euo pipefail
package=$(cd "$(dirname "$0")/.." && pwd)
root=$(cd "$package/../.." && pwd)
project=$(mktemp -d)
trap 'rm -rf "$project"' EXIT

cd "$package"
npm run build --silent
tarball=$(npm pack --silent --pack-destination "$project")

cd "$project"
echo '{"private":true,"type":"module"}' > package.json
npm install --silent --no-audit --no-fund "./$tarball"
# They come from the top of the repository
test -s node_modules/flow-wing/README.md && test -s node_modules/flow-wing/LICENSE
cat > index.ts <<'TS'
import { each, flow } from 'flow-wing';
const double = (n: number) => n * 2;
const f = flow('smoke', (list: number[], { run }) => run(each(double), list));
const result: number[] = await f([1, 2]);
if (result.join() !== '2,4') throw new Error(result.join());
TS
"$root/node_modules/.bin/tsc" --strict --module nodenext --target es2023 --lib es2023,dom index.ts
node index.js
node --input-type=commonjs -e "if (typeof require('flow-wing').flow !== 'function') process.exit(1)"
# The OpenTelemetry add-on needs its peer dependency. The library itself, checked above, works without it.
npm install --silent --no-audit --no-fund @opentelemetry/api
echo "import { openTelemetry } from 'flow-wing/otel'; import { flow } from 'flow-wing'; void flow('f', () => 1)(undefined, { hooks: openTelemetry() });" > otel.ts
"$root/node_modules/.bin/tsc" --strict --module nodenext --target es2023 --lib es2023,dom otel.ts
node otel.js
# The types of Cloudflare fit the add-on. It only runs there.
npm install --silent --no-audit --no-fund @cloudflare/workers-types
cat > worker.ts <<'TS'
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { flow } from 'flow-wing';
import { cloudflare } from 'flow-wing/cloudflare';
const double = flow('double', async (n: number, { run }) => run((m: number) => m * 2, n));
export class Double extends WorkflowEntrypoint<unknown, number> {
  run({ payload }: WorkflowEvent<number>, step: WorkflowStep) {
    return double(payload, { journal: cloudflare(step) });
  }
}
TS
"$root/node_modules/.bin/tsc" --strict --noEmit --module nodenext --target es2023 --lib es2023 --types @cloudflare/workers-types worker.ts
echo "package OK: installs, type-checks, and loads with import and require"
