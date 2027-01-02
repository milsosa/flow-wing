#!/usr/bin/env bash
# Installs the packed tarball into an empty project with npm, and uses it the way a user would.
# The unit tests run the source, so they cannot notice a package that does not load.
source "$(dirname "$0")/../../../scripts/packed-project.sh" core

# They come from the top of the repository
test -s node_modules/@flow-wing/core/README.md && test -s node_modules/@flow-wing/core/LICENSE
cat > index.ts <<'TS'
import { each, flow } from '@flow-wing/core';
const double = (n: number) => n * 2;
const f = flow('smoke', (list: number[], { run }) => run(each(double), list));
const result: number[] = await f([1, 2]);
if (result.join() !== '2,4') throw new Error(result.join());
TS
"$root/node_modules/.bin/tsc" --strict --module nodenext --target es2023 --lib es2023,dom index.ts
node index.js
node --input-type=commonjs -e "if (typeof require('@flow-wing/core').flow !== 'function') process.exit(1)"
echo "package OK: installs, type-checks, and loads with import and require"
