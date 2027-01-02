#!/usr/bin/env bash
# Installs the packed tarballs of core and this package into an empty npm project, and uses them as a user would.
source "$(dirname "$0")/../../../scripts/packed-project.sh" core otel

test -s node_modules/@flow-wing/otel/README.md && test -s node_modules/@flow-wing/otel/LICENSE
cat > otel.ts <<'TS'
import { flow } from '@flow-wing/core';
import { openTelemetry } from '@flow-wing/otel';
const result: number = await flow('f', () => 1)(undefined, { hooks: openTelemetry() });
if (result !== 1) throw new Error(String(result));
TS
"$root/node_modules/.bin/tsc" --strict --module nodenext --target es2023 --lib es2023,dom otel.ts
node otel.js
node --input-type=commonjs -e "if (typeof require('@flow-wing/otel').openTelemetry !== 'function') process.exit(1)"
echo "package OK: installs, type-checks, and loads with import and require"
