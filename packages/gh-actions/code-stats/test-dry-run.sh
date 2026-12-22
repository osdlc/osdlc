#!/usr/bin/env bash
# Checks the code-stats action's run.sh with a fake `gh` and a fake
# `code-stats` on PATH, in a scratch git repository: nothing touches GitHub or
# npm, so it needs no network and no secrets. Needs bash 3.2+, git and jq.
# Each case names what the run must do.
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
failures=0
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/bin"

pass() { echo "ok   $1"; }
fail() { echo "FAIL $1"; shift; printf '     %s\n' "$@"; failures=$((failures + 1)); }
has() { # name, file, substring
  if grep -qF -- "$3" "$2"; then pass "$1"; else fail "$1: expected '$3' in" "$(sed 's/^/     /' "$2")"; fi
}
lacks() { # name, file, substring
  if grep -qF -- "$3" "$2"; then fail "$1: unexpected '$3' in" "$(sed 's/^/     /' "$2")"; else pass "$1"; fi
}

# ---- fixtures -------------------------------------------------------------

repo="$work/repo"
git init -q "$repo"
git -C "$repo" -c user.name=t -c user.email=t@t commit -q --allow-empty -m base
base="$(git -C "$repo" rev-parse HEAD)"
echo 'export const a = 1' >"$repo/a.ts"
git -C "$repo" add a.ts
git -C "$repo" -c user.name=t -c user.email=t@t commit -q -m head
head="$(git -C "$repo" rev-parse HEAD)"

cat >"$work/bin/fake-code-stats" <<'EOF'
#!/usr/bin/env bash
echo "code-stats $*" >>"$FAKE_LOG"
[ -n "${FAKE_CS_EXIT:-}" ] && { echo "code-stats: boom" >&2; exit "$FAKE_CS_EXIT"; }
echo '<!-- code-stats:start -->'
echo '| Lines | Added |'
echo '|---|---:|'
echo '| Logic | 1 |'
i=0
while [ "$i" -lt "${FAKE_ROWS:-0}" ]; do echo "| row $i | 1 |"; i=$((i + 1)); done
echo '<!-- code-stats:end -->'
EOF

cat >"$work/bin/gh" <<'EOF'
#!/usr/bin/env bash
# Fake gh: the comment list comes from FAKE_IDS, writes are logged.
echo "gh $*" >>"$FAKE_LOG"
input=""
prev=""
for a in "$@"; do [ "$prev" = --input ] && input="$a"; prev="$a"; done
case "$*" in
  *--paginate*) printf '%s' "${FAKE_IDS:-}" ;;
  *"-X PATCH"* | *"-X POST"*)
    [ -n "${FAKE_GH_FAIL:-}" ] && exit 1
    cp "$input" "$FAKE_PAYLOAD"
    echo "https://github.com/o/r/pull/7#issuecomment-1" ;;
esac
EOF
chmod +x "$work/bin/gh" "$work/bin/fake-code-stats"

# run_action name, then env assignments. Leaves $log, $summary, $out, $stdout, $payload, $code.
run_action() {
  local name="$1"
  shift
  log="$work/$name.log"; summary="$work/$name.summary"; out="$work/$name.out"
  stdout="$work/$name.stdout"; payload="$work/$name.payload"
  : >"$log"; : >"$summary"; : >"$out"; rm -f "$payload"
  (cd "$repo" && env -i PATH="$work/bin:$PATH" HOME="$HOME" \
    FAKE_LOG="$log" FAKE_PAYLOAD="$payload" \
    RUNNER_TEMP="$work/tmp-$name" GITHUB_STEP_SUMMARY="$summary" GITHUB_OUTPUT="$out" \
    RUN_URL=https://github.com/o/r/actions/runs/1 REPO=o/r \
    BASE_SHA="$base" HEAD_SHA="$head" PR_NUMBER=7 HEAD_REPO=o/r \
    CODE_STATS_CMD="$work/bin/fake-code-stats" "$@" \
    bash "$here/run.sh" >"$stdout" 2>&1)
  code=$?
}

# ---- cases ----------------------------------------------------------------

run_action first
[ "$code" = 0 ] && pass "first run exits 0" || fail "first run exits 0: $code" "$(cat "$stdout")"
has "diffs base...head" "$log" "code-stats diff $base...$head"
lacks "no --detail by default" "$log" "--detail"
has "posts a new comment" "$log" "gh api -X POST repos/o/r/issues/7/comments"
lacks "first run edits nothing" "$log" "-X PATCH"
jq -r .body "$payload" >"$work/first.body"
has "comment starts with the marker" <(head -n1 "$work/first.body") "<!-- osdlc-code-stats-action -->"
has "comment has the table" "$work/first.body" "| Logic | 1 |"
has "comment names the range" "$work/first.body" "\`${base:0:7}...${head:0:7}\`"
has "summary has the table" "$summary" "| Logic | 1 |"
has "comment-url output" "$out" "comment-url=https://github.com/o/r/pull/7#issuecomment-1"
has "markdown-path output" "$out" "markdown-path="

run_action again FAKE_IDS=$'42\n43'
has "edits the first marked comment" "$log" "gh api -X PATCH repos/o/r/issues/comments/42"
lacks "a second run posts nothing new" "$log" "-X POST"

run_action fork HEAD_REPO=someone/r
[ "$code" = 0 ] && pass "fork exits 0" || fail "fork exits 0: $code"
lacks "fork: no gh call" "$log" "gh "
has "fork: says why" "$stdout" "pull request from a fork (someone/r)"
has "fork: summary still written" "$summary" "| Logic | 1 |"

run_action nocomment COMMENT=false
lacks "comment=false: no gh call" "$log" "gh "
has "comment=false: summary written" "$summary" "| Logic | 1 |"

run_action push PR_NUMBER=
lacks "not a pull request: no gh call" "$log" "gh "

run_action flags DETAIL=true EXTRA_ARGS="--generated dist/** --tree-sitter"
has "detail and args are passed" "$log" "--detail --generated dist/** --tree-sitter"

run_action long FAKE_ROWS=5000 MAX_COMMENT=2000
jq -r .body "$payload" >"$work/long.body"
[ "$(wc -c <"$work/long.body")" -lt 2300 ] && pass "long table is cut for the comment" || fail "long table is cut: $(wc -c <"$work/long.body")"
has "cut comment points at the summary" "$work/long.body" "the [job summary](https://github.com/o/r/actions/runs/1) has all of it"
has "summary keeps the whole table" "$summary" "| row 4999 | 1 |"

run_action ghfail FAKE_GH_FAIL=1
[ "$code" = 0 ] && pass "a failed comment write is not a failed step" || fail "failed write exits 0: $code"
has "failed write warns" "$stdout" "::warning::could not post the code-stats comment"

run_action csfail FAKE_CS_EXIT=3
[ "$code" != 0 ] && pass "a failed code-stats run fails the step" || fail "code-stats failure: $code"
has "failure names the exit code" "$stdout" "code-stats diff exited 3"
lacks "failure posts nothing" "$log" "gh "

run_action badversion CODE_STATS_VERSION=latest
[ "$code" != 0 ] && pass "version must be exact" || fail "version must be exact: $code"
has "bad version message" "$stdout" "code-stats-version must be an exact X.Y.Z"

run_action nobase BASE_SHA=
[ "$code" != 0 ] && pass "no base fails" || fail "no base fails: $code"
has "no base message" "$stdout" "run on pull_request, or set the base and head inputs"

echo
if [ "$failures" -eq 0 ]; then echo "all passed"; else echo "$failures failed"; exit 1; fi
