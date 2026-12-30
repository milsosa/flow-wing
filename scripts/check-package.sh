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
import { flow } from 'flow-wing';
const f = flow<number>('smoke').pipe((n) => `${n}`);
const result: string = await f(2);
if (result !== '2') throw new Error(result);
TS
"$root/node_modules/.bin/tsc" --strict --module nodenext --target es2023 --lib es2023,dom index.ts
node index.js
node --input-type=commonjs -e "if (typeof require('flow-wing').flow !== 'function') process.exit(1)"
echo "package OK: installs, type-checks, and loads with import and require"
