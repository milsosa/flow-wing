#!/usr/bin/env bash
# Installs the packed tarballs of core and this package into an empty npm project, and uses them as a user would.
source "$(dirname "$0")/../../../scripts/packed-project.sh" core cloudflare

test -s node_modules/@flow-wing/cloudflare/README.md && test -s node_modules/@flow-wing/cloudflare/LICENSE
node --input-type=module -e "import { cloudflare } from '@flow-wing/cloudflare'; if (typeof cloudflare !== 'function') process.exit(1)"
node --input-type=commonjs -e "if (typeof require('@flow-wing/cloudflare').cloudflare !== 'function') process.exit(1)"
# The types of Cloudflare fit the add-on. It only runs there.
npm install --silent --no-audit --no-fund @cloudflare/workers-types
cat > worker.ts <<'TS'
import { WorkflowEntrypoint, type WorkflowEvent, type WorkflowStep } from 'cloudflare:workers';
import { flow } from '@flow-wing/core';
import { cloudflare } from '@flow-wing/cloudflare';
const double = flow('double', async (n: number, { run }) => run((m: number) => m * 2, n));
export class Double extends WorkflowEntrypoint<unknown, number> {
  run(event: WorkflowEvent<number>, step: WorkflowStep) {
    return double(event.payload, { journal: cloudflare(event, step) });
  }
}
TS
"$root/node_modules/.bin/tsc" --strict --noEmit --module nodenext --target es2023 --lib es2023 --types @cloudflare/workers-types worker.ts
echo "package OK: installs, type-checks, and loads with import and require"
