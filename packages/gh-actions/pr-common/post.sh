#!/usr/bin/env bash
# Posts $RESULT (the JSON result) as a pull request comment, with a done or failed marker.
set -e  # no pipefail: `grep -q` may close a pipe early, as in the workflow it came from
: "${AGENT:?AGENT is required}"
label="$(printf '%s' "${AGENT:0:1}" | tr '[:lower:]' '[:upper:]')${AGENT:1}"
# Every comment ends with a marker, so a reader (or a script) can
# tell the run is finished: `<!-- AGENT-review: done head=<sha> -->`,
# or `failed`; answers use `AGENT-answer`. A review also opens with
# a visible "<Agent> review done" line naming the commit it covered.
head=$(git rev-parse HEAD 2>/dev/null || echo unknown)  # checkout may have failed
pushed=""
if [ "${MODE:-}" = run ]; then
  # The checkout moves when --apply pushes, so the head the run covered was saved first.
  if [ -s "$RUNNER_TEMP/$AGENT-pr-head" ]; then head=$(cat "$RUNNER_TEMP/$AGENT-pr-head"); fi
  if [ -s "$RUNNER_TEMP/$AGENT-pr-pushed" ]; then pushed=$(cat "$RUNNER_TEMP/$AGENT-pr-pushed"); fi
  # shellcheck source=/dev/null
  . "$(dirname "$0")/run-request.sh"
  parse_run_request
  skill="/${SKILL_TOKEN#/}"
  skill="${skill//[^A-Za-z0-9_.:\/-]/}"
  ran="ran $skill" cannot="could not run $skill"
  if [ "$RUN_KIND" = instruction ]; then ran="applied the instruction" cannot="could not apply the instruction"; fi
fi
kind=$AGENT-${MODE:-answer}
out="$RUNNER_TEMP/$AGENT-pr-answer.md"
if [ -s "$RESULT" ] && jq -e '.is_error == false' "$RESULT" > /dev/null 2>&1; then
  outcome=done
  {
    if [ "$MODE" = run ]; then
      echo "**$label $ran** for ${head:0:7}${pushed:+ and pushed ${pushed:0:7}}."
      echo
    fi
    if [ "$MODE" = review ]; then
      echo "**$label review done** for ${head:0:7}. The findings are below; respond to them now."
      echo
    fi
    jq -r '.result' "$RESULT"
  } > "$out"
else
  outcome=failed
  {
    if [ "$MODE" = run ]; then
      echo "**$label $cannot** for ${head:0:7}. [Run log]($RUN_URL)"
    elif [ "$MODE" = review ]; then
      echo "**$label review failed** for ${head:0:7}."
    else
      echo "$label could not answer. [Run log]($RUN_URL)"
    fi
    echo
    echo '```'
    jq -r '.result // .subtype // "no result"' "$RESULT" 2>/dev/null || echo "no result"
    echo '```'
  } > "$out"
fi
{
  echo
  echo "<sub>[Run log]($RUN_URL)</sub>"
  echo
  echo "<!-- $kind: $outcome head=$head -->"
} >> "$out"
if [ -z "${AUTO_NAME:-}" ]; then
  gh pr comment "$PR" --repo "$REPO" --body-file "$out"
  exit
fi
# An automatic run keeps one comment per name, the one whose last line is its marker. auto-pick.sh reads it too.
old=$(gh api --paginate "repos/$REPO/issues/$PR/comments" \
  --jq ".[] | select(.user.login == \"github-actions[bot]\") | {id, marker: (.body | sub(\"\\\\s+$\"; \"\") | split(\"\\n\") | last)}
    | select(.marker // \"\" | startswith(\"<!-- $AGENT-auto: $AUTO_NAME \")) | @json" | tail -n 1)
runs=$(jq -r '.marker | capture(" runs=(?<n>[0-9]+) ").n' <<< "${old:-null}" 2> /dev/null || echo 0)
echo "<!-- $AGENT-auto: $AUTO_NAME $outcome head=$head runs=$((runs + 1)) -->" >> "$out"
jq -Rs '{body: .}' "$out" > "$out.json"
if [ -n "$old" ]; then
  gh api -X PATCH "repos/$REPO/issues/comments/$(jq .id <<< "$old")" --input "$out.json" --jq .html_url
else
  gh api -X POST "repos/$REPO/issues/$PR/comments" --input "$out.json" --jq .html_url
fi
