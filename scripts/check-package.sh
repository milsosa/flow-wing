#!/usr/bin/env bash
# Installs the packed tarball into an empty project and uses it the way a user would.
# The unit tests run the source, so they cannot notice a package that does not load.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT

cd "$root"
npm run build --silent
tarball=$(npm pack --silent --ignore-scripts --pack-destination "$dir")

cd "$dir"
echo '{"private":true,"type":"module"}' > package.json
npm install --silent --no-audit --no-fund "./$tarball"
cat > index.ts <<'TS'
import { all, flow } from 'flow-wing';
const f = flow<number>('smoke').pipe(all({ double: (n) => n * 2, text: (n) => `${n}` }));
const result: { double: number; text: string } = await f(2);
if (result.double !== 4 || result.text !== '2') throw new Error(JSON.stringify(result));
TS
"$root/node_modules/.bin/tsc" --strict --module nodenext --target es2023 --lib es2023,dom index.ts
node index.js
node --input-type=commonjs -e "if (typeof require('flow-wing').flow !== 'function') process.exit(1)"
# The OpenTelemetry add-on needs its peer dependency. The library itself, checked above, works without it.
npm install --silent --no-audit --no-fund @opentelemetry/api
echo "import { openTelemetry } from 'flow-wing/otel'; import { flow } from 'flow-wing'; void flow()(undefined, { hooks: openTelemetry() });" > otel.ts
"$root/node_modules/.bin/tsc" --strict --module nodenext --target es2023 --lib es2023,dom otel.ts
node otel.js
echo "package OK: installs, type-checks, and loads with import and require"
