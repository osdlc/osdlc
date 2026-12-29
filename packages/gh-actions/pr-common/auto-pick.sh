#!/usr/bin/env bash
# Picks the skills to run on a pull request nobody asked about, from the
# configuration in $CONFIG (its fields are in README.md, "Automatic runs"), and
# prints `skills=<JSON array>` to $GITHUB_OUTPUT. Each entry is a skill of the
# configuration plus `request`, the comment that would have asked for it.
#
# Runs in a checkout of the pull request's head with origin/$BASE fetched.
# Needs $AGENT, $REPO, $PR and $BASE, and gh. Nothing in the checkout is run.
set -euo pipefail
: "${AGENT:?}" "${CONFIG:?}" "${REPO:?}" "${PR:?}" "${BASE:?}" "${GITHUB_OUTPUT:?}"

jq -e '(.maxRuns | type == "number") and (.skills | type == "array") and all(.skills[];
    (.name | test("^[a-z0-9-]+$")) and (.run | test("^(review|/[A-Za-z0-9_.:-]+)( [^\n]*)?$"))
    and (.run | test("(^|\\s)--(apply|model)(\\s|=|$)") | not)
    and (.model | test("^claude-[a-z0-9.-]+$"))
    and (.maxUsd | type == "number" and . > 0) and (.maxLines | type == "number")
    and (.paths | type == "array" and length > 0))' "$CONFIG" > /dev/null \
  || { echo "::error::$CONFIG is not a valid configuration of automatic skills"; exit 1; }

head=$(git rev-parse HEAD)
# post.sh ends a comment with its markers; the same text further up is a quote.
markers=$(gh api --paginate "repos/$REPO/issues/$PR/comments" \
  --jq '.[] | select(.user.login == "github-actions[bot]") | .body | sub("\\s+$"; "") | split("\n")[-2:][]')
max_runs=$(jq .maxRuns "$CONFIG")
picked='[]'
while IFS= read -r skill; do
  name=$(jq -r .name <<< "$skill")
  run=$(jq -r .run <<< "$skill")
  paths=()
  while IFS= read -r p; do paths+=("$p"); done < <(jq -r '.paths[]' <<< "$skill")
  # Binary files count "-", which awk adds as 0.
  stats=$(git diff --numstat "origin/$BASE...HEAD" -- "${paths[@]}" | awk '{ f++; n += $1 + $2 } END { print f + 0, n + 0 }')
  read -r files lines <<< "$stats"
  last=$(grep -oE "^<!-- $AGENT-auto: $name (done|failed) head=[0-9a-z]+ runs=[0-9]+ -->" <<< "$markers" | tail -n 1 || true)
  runs=$(sed -E 's/.* runs=([0-9]+) .*/\1/' <<< "${last:-<!-- runs=0 -->}")

  if [ "$files" -eq 0 ]; then why="no changed file matches its paths"
  elif [ "$lines" -gt "$(jq .maxLines <<< "$skill")" ]; then why="$lines changed lines is over its maxLines"
  elif [[ $last == *" done head=$head "* ]]; then why="it already ran on $head"
  elif [ "${run%% *}" = review ] && grep -qF "<!-- $AGENT-review: done head=$head -->" <<< "$markers"; then why="$head already has a review"
  elif [ "$runs" -ge "$max_runs" ]; then why="it ran $runs times on this pull request"
  else
    echo "$name: runs ($files files, $lines lines)"
    picked=$(jq -c --argjson s "$skill" --arg r "@$AGENT $run" '. + [$s + {request: $r}]' <<< "$picked")
    continue
  fi
  echo "$name: skipped, $why"
done < <(jq -c '.skills[]' "$CONFIG")
echo "skills=$picked" >> "$GITHUB_OUTPUT"
