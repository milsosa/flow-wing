#!/usr/bin/env bash
# Runs crapper (functions that are too complex for how well they are tested) or dryer (functions that repeat each other).
# Both are by Robert C. Martin and are not on npm. So a fixed version is kept in node_modules/.cache. Needs Python 3.11 or later.
set -euo pipefail
tool=$1
shift
case $tool in
  crapper) version=fdd0c01387e4211c74b23c2cdd11c06d90883838 ;;
  dryer) version=ad371d460854b937039410d2c3889a4da94a753a ;;
  *) echo "unknown tool: $tool" >&2 && exit 1 ;;
esac

home=node_modules/.cache/quality-tools/$tool-$version
if [ ! -e "$home/ready" ]; then
  rm -rf "$home" && mkdir -p "$home"
  curl --fail --silent --show-error --location "https://codeload.github.com/unclebob/$tool/tar.gz/$version" |
    tar xz -C "$home" --strip-components=1
  python3 -m venv "$home/.venv"
  # Version 2 of the language pack no longer has a function that both tools need.
  "$home/.venv/bin/pip" install --quiet --disable-pip-version-check tree-sitter==0.27.0 tree-sitter-language-pack==1.29.0
  touch "$home/ready"
fi

report=$(PYTHONPATH=$home/src "$home/.venv/bin/python" -m "$tool" "$@") || { echo "$report"; exit 1; }
echo "$report"
# dryer lists what it finds, but doesn't fail.
if [ "$tool" = dryer ]; then grep -q '^No duplicate candidates found' <<<"$report"; fi
