#!/usr/bin/env bash
# Writes the tree of osdlc/code-stats-action, the Marketplace copy of this
# action, into an empty or missing directory: the files below, at the root,
# with their modes. code-stats-action-release.yml commits it to the mirror.
#
#   build-mirror.sh <out-dir>
set -euo pipefail

die() { echo "::error::$*" >&2; exit 1; }

[ "$#" -eq 1 ] || die "usage: build-mirror.sh <out-dir>"
out="$1"
here="$(cd "$(dirname "$0")" && pwd)"
files=(action.yml run.sh test-dry-run.sh README.md CHANGELOG.md LICENSE-MIT LICENSE-APACHE)

if [ -e "$out" ] && [ -n "$(ls -A "$out")" ]; then die "$out is not empty"; fi
# The Marketplace lists the action under this name; it must stay unique.
grep -qx 'name: osdlc code-stats' "$here/action.yml" || die "action.yml must be named 'osdlc code-stats'"
# A link out of this directory has no target in the mirror.
if grep -nE '\]\(\.\./' "$here/README.md"; then die "README.md links outside the action"; fi

mkdir -p "$out"
for f in "${files[@]}"; do cp -p "$here/$f" "$out/$f"; done
echo "Wrote ${#files[@]} files to $out."
