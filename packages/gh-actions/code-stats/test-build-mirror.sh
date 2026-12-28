#!/usr/bin/env bash
# Checks build-mirror.sh: the mirror tree has the action at its root, keeps
# run.sh executable, and leaves out the files only osdlc/osdlc needs. Writes
# only to a scratch directory.
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
failures=0
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

pass() { echo "ok   $1"; }
fail() { echo "FAIL $1"; shift; printf '     %s\n' "$@"; failures=$((failures + 1)); }

out="$work/tree"
if "$here/build-mirror.sh" "$out" >"$work/stdout" 2>&1; then pass "builds"; else fail "builds" "$(cat "$work/stdout")"; fi

want="CHANGELOG.md LICENSE-APACHE LICENSE-MIT README.md action.yml run.sh test-dry-run.sh"
got="$(cd "$out" && ls -A | LC_ALL=C sort | tr '\n' ' ' | sed 's/ $//')"
[ "$got" = "$want" ] && pass "exactly the action's files" || fail "files" "want: $want" "got:  $got"
[ -x "$out/run.sh" ] && pass "run.sh stays executable" || fail "run.sh is not executable"
[ -x "$out/test-dry-run.sh" ] && pass "test-dry-run.sh stays executable" || fail "test-dry-run.sh is not executable"
cmp -s "$here/action.yml" "$out/action.yml" && pass "action.yml is unchanged" || fail "action.yml differs"

(cd "$out" && ./test-dry-run.sh >"$work/mirror-test" 2>&1) && pass "the dry-run test passes in the mirror" || fail "dry-run test in the mirror" "$(tail -5 "$work/mirror-test")"

if "$here/build-mirror.sh" "$out" >"$work/again" 2>&1; then fail "a non-empty directory is refused"; else pass "a non-empty directory is refused"; fi
grep -qF "is not empty" "$work/again" && pass "refusal says why" || fail "refusal message" "$(cat "$work/again")"

echo
if [ "$failures" -eq 0 ]; then echo "all passed"; else echo "$failures failed"; exit 1; fi
