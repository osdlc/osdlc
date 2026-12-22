#!/usr/bin/env bash
# Runs steps of ts-packages-release.yml, read from the workflow with yq,
# against small package trees and git repositories, with fake npm, pnpm and
# gh programs on PATH. Needs no network. The steps: "Refuse a package that is
# not on npm yet", select-mode's `plan`, "Tag and release", "Write the pull
# request body", and the CHANGELOG_ENTRY_JS they share.
set -uo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
workflow="$here/../../../.github/workflows/ts-packages-release.yml"
T="$(mktemp -d)"
trap 'rm -rf "$T"' EXIT
failures=0

yq '.jobs.pack.steps[] | select(.name == "Refuse a package that is not on npm yet") | .run' \
  "$workflow" > "$T/step.sh"
if ! [ -s "$T/step.sh" ]; then
  echo "FAIL could not read the step from $workflow"
  exit 1
fi

# npm view <name> succeeds unless the name starts with @new/.
mkdir -p "$T/bin"
cat > "$T/bin/npm" <<'FAKE'
#!/usr/bin/env bash
case "$2" in
  @new/*) echo "npm error code E404" >&2; exit 1 ;;
  *) echo "$2" ;;
esac
FAKE
cat > "$T/bin/pnpm" <<'FAKE'
#!/usr/bin/env bash
[ "$*" = "exec package-checks config tsDir" ] && echo packages/ts
FAKE
chmod +x "$T/bin/npm" "$T/bin/pnpm"

# tree <dir> <folder>=<name>...
tree() {
  local dir="$1" spec
  shift
  rm -rf "$dir"
  mkdir -p "$dir"
  for spec in "$@"; do
    mkdir -p "$dir/${spec%%=*}"
    printf '{ "name": "%s" }\n' "${spec#*=}" > "$dir/${spec%%=*}/package.json"
  done
}

# check <name> <want exit> <want text> <dir> <ts-checks> <package-globs>
check() {
  local name="$1" want_status="$2" want_text="$3" dir="$4" status=0 out
  out="$(cd "$dir" && PATH="$T/bin:$PATH" TS_CHECKS="$5" PACKAGE_GLOBS="$6" \
    bash --noprofile --norc -eo pipefail "$T/step.sh" 2>&1)" || status=$?
  if [ "$status" -eq "$want_status" ] && grep -qF -- "$want_text" <<<"$out"; then
    echo "ok   $name"
  else
    echo "FAIL $name: want exit $want_status and \"$want_text\", got exit $status:"
    printf '     %s\n' "$out"
    failures=$((failures + 1))
  fi
}

tree "$T/models" profiles/claims=@osdlc/claims profiles/sdlc=@osdlc/sdlc corpora/starter=@osdlc/starter
tree "$T/unstaged" profiles/claims=@osdlc/claims corpora/starter=@new/starter
tree "$T/ts" packages/ts/lib=@osdlc/lib
tree "$T/ts-unstaged" packages/ts/lib=@osdlc/lib packages/ts/new=@new/lib

check "every package on npm" 0 "" "$T/models" false "profiles/* corpora/*"
check "space-separated globs reach every entry" 1 "@new/starter is not on npm yet" \
  "$T/unstaged" false "profiles/* corpora/*"
check "newline-separated globs reach every entry" 1 "@new/starter is not on npm yet" \
  "$T/unstaged" false $'profiles/*\ncorpora/*\n'
check "a misspelt entry with a wildcard" 1 "the package-globs entry profle/* matches no package folder" \
  "$T/models" false "profle/* corpora/*"
check "a misspelt entry without a wildcard" 1 "the package-globs entry profiles/clams matches no package folder" \
  "$T/models" false "profiles/clams corpora/*"
check "a blank package-globs" 1 "package-globs is set but names no folder" \
  "$T/models" false "   "
check "ts-checks false without package-globs" 1 "ts-checks: false needs package-globs" \
  "$T/models" false ""
check "the default reads tsDir" 0 "" "$T/ts" true ""
check "the default refuses a package not on npm" 1 "@new/lib is not on npm yet" \
  "$T/ts-unstaged" true ""
check "an empty tsDir" 1 "no packages in packages/ts" "$T/models" true ""

# The release steps below read CHANGELOG_ENTRY_JS from the workflow's env.
CHANGELOG_ENTRY_JS="$(yq '.env.CHANGELOG_ENTRY_JS' "$workflow")"
export CHANGELOG_ENTRY_JS

# step <job> <yq condition> <file>: write that job's step script to <file>.
step() {
  yq ".jobs.\"$1\".steps[] | select($2) | .run" "$workflow" > "$3"
  if ! [ -s "$3" ]; then
    echo "FAIL could not read the $1 step $2 from $workflow"
    exit 1
  fi
}
step select-mode '.id == "plan"' "$T/plan.sh"
step tag '.name == "Tag and release"' "$T/tag.sh"
step version '.name == "Write the pull request body"' "$T/body.sh"

# expect <name> <want> <got>
expect() {
  if [ "$2" = "$3" ]; then
    echo "ok   $1"
  else
    echo "FAIL $1: want:"
    printf '     %s\n' "$2"
    echo "     got:"
    printf '     %s\n' "$3"
    failures=$((failures + 1))
  fi
}

# CHANGELOG_ENTRY_JS
cat > "$T/CHANGELOG.md" <<'MD'
# @x/a

## [Unreleased]

## [1.2.0] - 2026-12-21

### Added

- New.

```md
## 1.1.0 inside code
```

## 1.1.0

### Patch Changes

- Old.
MD
entry() { node -e "$CHANGELOG_ENTRY_JS" "$T/CHANGELOG.md" "$1"; }
expect "entry under a Keep a Changelog heading" $'### Added\n\n- New.\n\n```md\n## 1.1.0 inside code\n```' "$(entry 1.2.0)"
expect "entry under a changesets heading" $'### Patch Changes\n\n- Old.' "$(entry 1.1.0)"
expect "no entry for a version not listed" "" "$(entry 1.0.0)"
expect "a dot in the version matches only a dot" "" "$(entry 1x2.0)"
expect "no entry from a missing file" "" "$(node -e "$CHANGELOG_ENTRY_JS" "$T/none.md" 1.2.0)"

# select-mode's plan step, with a pnpm that writes $PLAN as the publish plan.
mkdir -p "$T/planbin"
cat > "$T/planbin/pnpm" <<'FAKE'
#!/usr/bin/env bash
[ "$1 $2 $3 $4" = "exec changeset publish-plan --output" ] || { echo "unexpected: pnpm $*" >&2; exit 1; }
mkdir -p "$(dirname "$5")"
printf '%s\n' "$PLAN" > "$5"
FAKE
chmod +x "$T/planbin/pnpm"

# planned <name> <select-mode's mode> <publish plan> <want outputs on one line>
planned() {
  : > "$T/plan-output"
  PATH="$T/planbin:$PATH" MODE="$2" PLAN="$3" RUNNER_TEMP="$T/runner" GITHUB_OUTPUT="$T/plan-output" \
    bash --noprofile --norc -eo pipefail "$T/plan.sh" > "$T/plan-log" 2>&1 || echo "exit $?" >> "$T/plan-output"
  expect "$1" "$4" "$(tr '\n' ' ' < "$T/plan-output")"
}
empty='{"version":1,"plan":[]}'
one='{"version":1,"plan":[[{"kind":"publish","name":"@x/a","version":"1.2.0"}]]}'
planned "no changesets and versions to publish: publish only" publish "" "version=false publish=true "
planned "changesets pending, nothing to publish: version only" version "$empty" "version=true publish=false "
planned "changesets pending and a version to publish: both" version "$one" "version=true publish=true "
planned "only empty changesets and a version to publish: publish" none "$one" "version=false publish=true "
planned "only empty changesets, nothing to publish: neither" none "$empty" "version=false publish=false "
planned "an unknown mode fails" other "" "exit 1 "

# A repository like a caller's: @x/a in pkgs/a and @x/b in pkgs/b. @x/a's
# 1.1.0 is set on a branch merged into main, as a Version Packages pull
# request is, and main moves on after it.
repo="$T/repo"
git init -q -b main "$repo"
g() { git -C "$repo" -c user.name=test -c user.email=test@example.com "$@"; }
manifest() { printf '{\n  "name": "%s",\n  "version": "%s"\n}\n' "$1" "$2"; }
mkdir -p "$repo/pkgs/a" "$repo/pkgs/b"
manifest @x/a 1.0.0 > "$repo/pkgs/a/package.json"
manifest @x/b 1.0.0 > "$repo/pkgs/b/package.json"
printf '# @x/b\n\n## 1.0.0\n\n### Major Changes\n\n- First.\n' > "$repo/pkgs/b/CHANGELOG.md"
g add -A
g commit -qm "first"
first="$(g rev-parse HEAD)"
g checkout -qb release
manifest @x/a 1.1.0 > "$repo/pkgs/a/package.json"
printf '# @x/a\n\n## [Unreleased]\n\n## [1.1.0] - 2026-12-21\n\n### Fixed\n\n- A fix.\n' > "$repo/pkgs/a/CHANGELOG.md"
g add -A
g commit -qm "Version Packages"
g checkout -q main
echo one > "$repo/other.txt"
g add -A
g commit -qm "other work"
g merge -q --no-ff release -m "Merge the Version Packages pull request"
merged="$(g rev-parse HEAD)"
echo two >> "$repo/other.txt"
g commit -qam "later work, outside the packages"
later="$(g rev-parse HEAD)"

# pnpm lists the workspace; gh keeps tags in $GH_TAGS ("<tag> <sha>" lines),
# logs releases to $GH_LOG, and edits a pull request body into $GH_BODY.
mkdir -p "$T/ghbin"
cat > "$T/ghbin/pnpm" <<'FAKE'
#!/usr/bin/env bash
[ "$*" = "-r ls --depth -1 --json" ] || { echo "unexpected: pnpm $*" >&2; exit 1; }
root="$(pwd -P)"
printf '[{"name":"root","path":"%s","private":true},{"name":"@x/a","version":"1","path":"%s/pkgs/a"},{"name":"@x/b","version":"1","path":"%s/pkgs/b"}]\n' "$root" "$root" "$root"
FAKE
cat > "$T/ghbin/gh" <<'FAKE'
#!/usr/bin/env bash
case "$1 $2" in
  "api repos/o/r/git/refs")
    tag="${4#ref=refs/tags/}"
    if grep -q "^$tag " "$GH_TAGS"; then echo "Reference already exists" >&2; exit 1; fi
    echo "$tag ${6#sha=}" >> "$GH_TAGS" ;;
  "api repos/o/r/git/ref/tags/"*)
    tag="${2#repos/o/r/git/ref/tags/}"
    grep "^$tag " "$GH_TAGS" | cut -d' ' -f2 | grep . || { echo "Not Found" >&2; exit 1; } ;;
  "release view") grep -qxF "$3" "$GH_RELEASES" ;;
  "release create")
    echo "release $3 ${11} $(tr '\n' '|' < "${10}")" >> "$GH_LOG"
    echo "$3" >> "$GH_RELEASES" ;;
  "pr edit") cp "$7" "$GH_BODY" ;;
  *) echo "unexpected: gh $*" >&2; exit 1 ;;
esac
FAKE
chmod +x "$T/ghbin/pnpm" "$T/ghbin/gh"

# tagged <name> <GITHUB_SHA> <published packages> <want exit>: runs the tag
# step from $repo; the tags are then in $GH_TAGS and the log in $T/tag-log.
tagged() {
  local status=0
  (cd "$repo" && PATH="$T/ghbin:$PATH" GITHUB_SHA="$2" GITHUB_REPOSITORY=o/r RUNNER_TEMP="$T/runner" \
    GH_TAGS="$T/tags" GH_RELEASES="$T/releases" GH_LOG="$T/gh-log" PACKAGES="$3" \
    bash --noprofile --norc -eo pipefail "$T/tag.sh") > "$T/tag-log" 2>&1 || status=$?
  expect "$1: exit" "$4" "$status"
  if [ "$status" != "$4" ]; then sed 's/^/     | /' "$T/tag-log"; fi
}
reset_gh() { : > "$T/tags"; : > "$T/releases"; : > "$T/gh-log"; }

reset_gh
tagged "tags on the version commits" "$later" \
  '[{"name":"@x/a","version":"1.1.0"},{"name":"@x/b","version":"1.0.0"}]' 0
expect "the merge that set a version holds its tag; an older one holds the other" \
  "@x/a@1.1.0 $merged
@x/b@1.0.0 $first" "$(cat "$T/tags")"
expect "each release has its CHANGELOG entry" \
  "release @x/a@1.1.0 --prerelease=false ### Fixed||- A fix.
release @x/b@1.0.0 --prerelease=false ### Major Changes||- First." "$(cat "$T/gh-log")"

before="$(cat "$T/tags" "$T/gh-log")"
tagged "a re-run" "$later" '[{"name":"@x/a","version":"1.1.0"}]' 0
expect "a re-run leaves the tags and releases as they are" "$before" "$(cat "$T/tags" "$T/gh-log")"

reset_gh
echo "@x/a@1.1.0 $first" > "$T/tags"
tagged "a tag already elsewhere" "$later" '[{"name":"@x/a","version":"1.1.0"}]' 0
expect "a tag already elsewhere stays, with a warning" "@x/a@1.1.0 $first" "$(cat "$T/tags")"
expect "a tag already elsewhere: the warning" "1" "$(grep -c 'is already on' "$T/tag-log" | tr -d ' ')"

reset_gh
tagged "a version no commit sets" "$later" '[{"name":"@x/a","version":"2.0.0-rc.1"}]' 0
expect "a version no commit sets goes on the published commit, as a prerelease" \
  "@x/a@2.0.0-rc.1 $later|release @x/a@2.0.0-rc.1 --prerelease=true " \
  "$(cat "$T/tags")|$(cat "$T/gh-log")"

reset_gh
echo "changed" > "$repo/pkgs/a/README.md"
g add -A
g commit -qm "change @x/a after its version"
changed="$(g rev-parse HEAD)"
tagged "a package changed after its version" "$changed" '[{"name":"@x/a","version":"1.1.0"}]' 0
expect "a package changed after its version is tagged on the published commit" \
  "@x/a@1.1.0 $changed" "$(cat "$T/tags")"

reset_gh
tagged "a package not in the workspace" "$changed" '[{"name":"@x/c","version":"1.0.0"}]' 1
expect "a package not in the workspace: the error" "1" "$(grep -c '@x/c is not a package of this workspace' "$T/tag-log" | tr -d ' ')"

# The version job's body step: the working tree has @x/b at 1.1.0, against
# the commit the run is on.
# body <name> <want exit>: runs the step from $repo; the body is in $T/body.
body() {
  local status=0
  rm -f "$T/body"
  (cd "$repo" && PATH="$T/ghbin:$PATH" GITHUB_SHA="$(g rev-parse HEAD)" GITHUB_REPOSITORY=o/r \
    GITHUB_REF_NAME=main RUNNER_TEMP="$T/runner" PR=7 GH_BODY="$T/body" \
    bash --noprofile --norc -eo pipefail "$T/body.sh") > "$T/body-log" 2>&1 || status=$?
  expect "$1: exit" "$2" "$status"
  if [ "$status" != "$2" ]; then sed 's/^/     | /' "$T/body-log"; fi
}
body "no version changed" 0
expect "no version changed: the body is left alone" "no body" "$([ -e "$T/body" ] && echo body || echo "no body")"
manifest @x/b 1.1.0 > "$repo/pkgs/b/package.json"
printf '# @x/b\n\n## [Unreleased]\n\n## [1.1.0] - 2026-12-22\n\n### Added\n\n- More.\n\n## 1.0.0\n\n- First.\n' \
  > "$repo/pkgs/b/CHANGELOG.md"
body "a version changed" 0
expect "the body has the changed package's entry only" \
  "Merging this pull request publishes the versions below to npm. Each push to main with new changesets updates it.

# Releases

## @x/b@1.1.0

### Added

- More." "$(cat "$T/body" 2>/dev/null)"
g checkout -q -- .

if [ "$failures" -ne 0 ]; then
  echo "$failures failed"
  exit 1
fi
echo "all passed"
