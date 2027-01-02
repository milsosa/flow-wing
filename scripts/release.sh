#!/usr/bin/env bash
# Publishes all packages with the version that is in their package.json. Used by the "Publish to npm" workflow.
# After a failure, run it again on the same commit: packages that are already on npm are skipped.
set -euo pipefail
cd "$(dirname "$0")/.."

version=$(node -p "require('./packages/core/package.json').version")
case $version in
  *-*) tag=beta ;; # such as 3.0.0-beta.0
  *) tag=latest ;;
esac

# Goes first, because Git refuses it if another commit has already been released with this version
git push origin "HEAD:refs/tags/v$version"
pnpm --recursive publish --tag "$tag"
