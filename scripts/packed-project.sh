# Packs the given packages into an empty npm project and installs their tarballs.
# Sourced by each package's scripts/check-package.sh, which gets $root and $project, and ends up in $project.
set -euo pipefail
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
project=$(mktemp -d)
trap 'rm -rf "$project"' EXIT

tarballs=()
for name in "$@"; do
  (
    cd "$root/packages/$name"
    pnpm --silent build
    pnpm --silent pack --out "$project/$name.tgz"
  )
  tarballs+=("./$name.tgz")
done

cd "$project"
echo '{"private":true,"type":"module"}' > package.json
npm install --silent --no-audit --no-fund "${tarballs[@]}"
