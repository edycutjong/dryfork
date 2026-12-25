#!/usr/bin/env bash
# The package for npm: what `npm pack` makes, with npm/README.md as its page. It publishes nothing.
# usage: bash scripts/npm-package.sh [folder]     then: npm publish <the file it names> --access public
set -euo pipefail
out="${1:-$(mktemp -d)}"
mkdir -p "$out"
out="$(cd "$out" && pwd)"
cd "$(dirname "$0")/.."
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
name="$(npm pack --silent --ignore-scripts --pack-destination "$work")"
tar xzf "$work/$name" -C "$work"
cp npm/README.md "$work/package/README.md"
(cd "$work/package" && npm pack --silent --ignore-scripts --pack-destination "$out" >/dev/null)
echo "$out/$name"
