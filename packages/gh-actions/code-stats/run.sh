#!/usr/bin/env bash
# Runs `code-stats diff <base>...<head>`, writes the table to the job summary,
# and keeps one comment with it on the pull request: the comment that starts
# with the marker is edited, or one is created when there is none.
# CODE_STATS_CMD replaces `npx --yes @osdlc/code-stats@<version>`, for tests.
#
# Exit policy: a bad input, missing history or a failed code-stats run fails
# the step. A comment that cannot be written (a read-only token, a fork) is a
# notice or a warning: the job summary still has the table.
set -euo pipefail

: "${REPO:?REPO is required}"
CODE_STATS_VERSION="${CODE_STATS_VERSION:-0.3.3}"
BASE_SHA="${BASE_SHA:-}"
HEAD_SHA="${HEAD_SHA:-}"
PR_NUMBER="${PR_NUMBER:-}"
HEAD_REPO="${HEAD_REPO:-}"
COMMENT="${COMMENT:-true}"
DETAIL="${DETAIL:-false}"
EXTRA_ARGS="${EXTRA_ARGS:-}"
RUN_URL="${RUN_URL:-}"
MAX_COMMENT="${MAX_COMMENT:-60000}"
marker='<!-- osdlc-code-stats-action -->'
tmp="${RUNNER_TEMP:-${TMPDIR:-/tmp}}/code-stats-action"
summary="${GITHUB_STEP_SUMMARY:-/dev/null}"
output="${GITHUB_OUTPUT:-/dev/null}"

die() { echo "code-stats: $*" >&2; exit 1; }

[[ "$CODE_STATS_VERSION" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "code-stats-version must be an exact X.Y.Z, not '$CODE_STATS_VERSION'"
case "$COMMENT" in true | false) ;; *) die "comment must be true or false, not '$COMMENT'" ;; esac
case "$DETAIL" in true | false) ;; *) die "detail must be true or false, not '$DETAIL'" ;; esac
[ -n "$BASE_SHA" ] && [ -n "$HEAD_SHA" ] || die "no base and head: run on pull_request, or set the base and head inputs"

# `base...head` needs both commits and their merge base. A shallow checkout has
# neither, so the history is fetched here rather than failing on it.
git rev-parse --git-dir >/dev/null 2>&1 || die "not a git checkout: run actions/checkout first"
if [ "$(git rev-parse --is-shallow-repository)" = true ]; then
  echo "code-stats: shallow checkout, fetching the history (set fetch-depth: 0 to skip this)"
  git fetch --no-tags --quiet --unshallow origin
fi
for sha in "$BASE_SHA" "$HEAD_SHA"; do
  git cat-file -e "$sha^{commit}" 2>/dev/null || git fetch --no-tags --quiet origin "$sha" ||
    die "cannot fetch $sha"
done

mkdir -p "$tmp"
md="$tmp/stats.md"
body="$tmp/comment.md"

read -r -a cmd <<<"${CODE_STATS_CMD:-npx --yes @osdlc/code-stats@$CODE_STATS_VERSION}"
args=(diff "$BASE_SHA...$HEAD_SHA")
[ "$DETAIL" = true ] && args+=(--detail)
read -r -a extra <<<"$EXTRA_ARGS"
args+=(${extra[@]+"${extra[@]}"})

code=0
"${cmd[@]}" "${args[@]}" >"$md" || code=$?
[ "$code" = 0 ] || die "code-stats diff exited $code"

footer="<sub>@osdlc/code-stats $CODE_STATS_VERSION, \`${BASE_SHA:0:7}...${HEAD_SHA:0:7}\`${RUN_URL:+ · [run]($RUN_URL)}</sub>"
{
  printf '%s\n## Change statistics\n\n' "$marker"
  cat "$md"
  printf '\n%s\n' "$footer"
} >"$body"
cat "$body" >>"$summary"
echo "markdown-path=$md" >>"$output"

# A comment holds at most 65536 characters. A longer table is cut at a line
# end, with a pointer to the job summary, which has all of it.
if [ "$(wc -c <"$body" | tr -d ' ')" -gt "$MAX_COMMENT" ]; then
  {
    head -c "$MAX_COMMENT" "$body" | sed '$d'
    printf '\n_Cut at %s characters; the [job summary](%s) has all of it._\n\n%s\n' "$MAX_COMMENT" "$RUN_URL" "$footer"
  } >"$tmp/cut.md"
  mv "$tmp/cut.md" "$body"
fi

if [ "$COMMENT" != true ]; then exit 0; fi
if [ -z "$PR_NUMBER" ]; then
  echo "code-stats: not a pull request, so the table is in the job summary only"
  exit 0
fi
if [ -n "$HEAD_REPO" ] && [ "$HEAD_REPO" != "$REPO" ]; then
  echo "::notice::pull request from a fork ($HEAD_REPO): its token cannot comment, so the table is in the job summary only"
  exit 0
fi

warn() { echo "::warning::could not $1 the code-stats comment (does the token have pull-requests: write?)"; exit 0; }
ids="$(gh api --paginate "repos/$REPO/issues/$PR_NUMBER/comments" \
  --jq ".[] | select(.body | startswith(\"$marker\")) | .id")" || warn read
id="${ids%%$'\n'*}"
jq -n --rawfile body "$body" '{body: $body}' >"$tmp/payload.json"
if [ -n "$id" ]; then
  url="$(gh api -X PATCH "repos/$REPO/issues/comments/$id" --input "$tmp/payload.json" --jq .html_url)" || warn update
  echo "code-stats: updated $url"
else
  url="$(gh api -X POST "repos/$REPO/issues/$PR_NUMBER/comments" --input "$tmp/payload.json" --jq .html_url)" || warn post
  echo "code-stats: posted $url"
fi
echo "comment-url=$url" >>"$output"
