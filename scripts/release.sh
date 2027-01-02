#!/usr/bin/env bash
# Publishes all packages with the version that is in their package.json. Used by the "Publish to npm" workflow.
# After a failure, run it again on the same commit: packages that are already on npm are skipped.
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(node -p "require('./packages/core/package.json').version")
# What `npm install` picks. The betas of version 3 too, because there is no final version under these names yet.
# A later beta, such as 4.0.0-beta.0, must not replace the final version before it.
case $version in
  3.0.0-*) tag=latest ;;
  *-*) tag=beta ;;
  *) tag=latest ;;
esac

# Goes first, because Git refuses it if another commit has already been released with this version
git push origin "HEAD:refs/tags/v$version"
pnpm --recursive publish --tag "$tag"
