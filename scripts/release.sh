#!/usr/bin/env bash
# Publishes the commit that `main` is at, with the version that is in its package.json files. Used by the "Publish to npm" workflow.
# See RELEASING.md.
# After a failure, run it again on the same commit: packages that are already on npm are skipped.
set -euo pipefail
cd "$(dirname "$0")/.."

stop() {
  echo "Not released: $1" >&2
  exit 1
}

version=$(node -p "require('./packages/core/package.json').version")

commit_at() { git ls-remote origin "$1" | cut -f1; }
commit=$(git rev-parse HEAD)
main=$(commit_at refs/heads/main)
released=$(commit_at "refs/tags/v$version")

[[ -z $(git status --porcelain) ]] || stop "the folder has changes or extra files. Commit, move or delete them: git status"
# Once a commit has its tag, it can be published again after a failure, also when `main` has moved on
if [[ -z $released ]]; then
  [[ $commit == "$main" ]] || stop "this is not the latest commit of main on GitHub: git switch main && git pull"
elif [[ $released != "$commit" ]]; then
  stop "v$version belongs to another commit. Raise the version in a pull request first"
fi

# All checks come before the tag, because with it this version belongs to this commit
pnpm typecheck
pnpm test
pnpm test:package
git push origin "$commit:refs/tags/v$version"
# pnpm's own Git checks would refuse a second try once `main` has moved on
pnpm --recursive publish --no-git-checks
