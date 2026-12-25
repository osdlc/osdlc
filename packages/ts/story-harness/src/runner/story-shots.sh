#!/usr/bin/env bash
# Story screenshot baselines: shoot every enrolled story of a built Storybook in
# light and dark, and compare each shot with its committed baseline.
#
#   story-shots <package dir> [--update | --a11y | --walk] [--with-a11y] [--include p1,p2] [--exclude p3] [--settle-ms N]
#
# The package's `story-shots` command runs this script.
#
# <package dir> holds `storybook-static/` (build it first) and the baselines in
# `.storybook/baselines/`. `--include` / `--exclude` are story id prefixes.
# `--update` rewrites the baselines instead of comparing, and prunes baselines
# of stories that no longer exist or are now skipped (only those the filter
# covers). Commit what it writes.
#
# `--a11y` runs the accessibility check instead: axe-core over every enrolled
# story in light and dark, failing on any WCAG 2.2 A or AA violation unless a
# story sets `parameters.a11y.test: 'todo'` (see story-a11y.e2e.ts). It reads
# and writes no baselines; the violations are in
# `<package dir>/test-results/story-a11y/a11y-report.json`.
#
# `--with-a11y` adds that accessibility check to the screenshot check or to
# `--update`: each story is opened once, shot, then scanned. The violations go
# to the same file as under `--a11y`.
#
# `--walk` runs the keyboard walk instead: every enrolled story in light is
# tabbed through from the start of the document, and Shift+Tab back
# (story-walk.e2e.ts). It is a survey, not a gate: it fails only on a story
# that errors. A screenshot and the facts of each stop are in
# `<package dir>/test-results/story-walk/walk/<story>/`, and `walk-report.json`
# beside it holds every story's record. `WALK_MAX=N` sets the stops per story
# (default 40).
#
# The browser always runs in the pinned Playwright image as linux/amd64, so a
# laptop and CI produce the same pixels (why: D-03,
# https://github.com/osdlc/osdlc/blob/main/packages/ts/story-harness/docs/planning/decisions/D-03-baselines-in-a-pinned-container.md).
# The static Storybook is served inside the container, so no host port is used.
#
# SHOT_WORKERS=N sets the Playwright worker count in the container.
# STORY_SHOTS_PLATFORM sets the container platform (default linux/amd64).
# bin/story-shots.js sets two more: STORY_SHOTS_PREFLIGHT=1 checks the
# arguments, the build and Docker, then exits, and STORY_SHOTS_CONTAINER names
# the container.
#
# On a failure the expected/actual/diff images are in
# `<package dir>/test-results/story-shots/`.
set -euo pipefail

RUNNER="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck source=platform.sh
source "$RUNNER/platform.sh"
# The image and the @playwright/test installed in it must be the same version.
PLAYWRIGHT_VERSION="1.62.1"
IMAGE="mcr.microsoft.com/playwright:v${PLAYWRIGHT_VERSION}-noble"
# The axe-core installed for --a11y and --with-a11y. Keep it on the version your
# @storybook/addon-a11y resolves to, so the panel and this check agree.
AXE_VERSION="4.14.1"
PLATFORM="${STORY_SHOTS_PLATFORM:-linux/amd64}"

usage() {
  echo "usage: story-shots <package dir> [--update | --a11y | --walk] [--with-a11y] [--include p1,p2] [--exclude p3] [--settle-ms N]" >&2
  exit 2
}
fail() {
  echo "story-shots: $*" >&2
  exit 2
}
[[ $# -ge 1 ]] || usage
PKG="$(cd "$1" && pwd -P)"
shift

MODE="check"
WITH_A11Y=""
INCLUDE=""
EXCLUDE=""
# Empty: the runner's own default (DEFAULT_SETTLE_MS in story.ts) applies.
SETTLE_MS=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --update | --a11y | --walk)
      [[ "$MODE" == "check" ]] || fail "pass one of --update, --a11y and --walk"
      MODE="${1#--}" ;;
    --with-a11y) WITH_A11Y=1 ;;
    --include | --exclude | --settle-ms)
      [[ $# -ge 2 ]] || fail "$1 needs a value"
      case "$1" in
        --include) INCLUDE="$2" ;;
        --exclude) EXCLUDE="$2" ;;
        --settle-ms) SETTLE_MS="$2" ;;
      esac
      shift ;;
    *) fail "unknown argument $1" ;;
  esac
  shift
done
if [[ -n "$WITH_A11Y" ]] && [[ "$MODE" == "a11y" || "$MODE" == "walk" ]]; then
  echo "story-shots: --with-a11y goes with the screenshot check or --update, not with --$MODE" >&2
  usage
fi
# The same items the shooting side's splitList gives: story ids hold no
# spaces, so drop them, then drop empty items. The prune below then only
# splits on commas.
normalize() {
  local list="${1//[[:space:]]/}"
  while [[ "$list" == *,,* ]]; do list="${list//,,/,}"; done
  list="${list#,}"
  echo "${list%,}"
}
INCLUDE="$(normalize "$INCLUDE")"
EXCLUDE="$(normalize "$EXCLUDE")"

is_count() { [[ "$1" =~ ^[0-9]+$ ]]; }
if [[ -n "$SETTLE_MS" ]] && ! is_count "$SETTLE_MS"; then
  fail "--settle-ms takes a whole number of milliseconds, got $SETTLE_MS"
fi
if [[ -n "${SHOT_WORKERS:-}" ]] && { ! is_count "$SHOT_WORKERS" || [[ "$SHOT_WORKERS" -lt 1 ]]; }; then
  fail "SHOT_WORKERS takes a whole number of at least 1, got $SHOT_WORKERS"
fi
if [[ -n "${WALK_MAX:-}" ]] && { ! is_count "$WALK_MAX" || [[ "$WALK_MAX" -lt 1 ]]; }; then
  fail "WALK_MAX takes a whole number of at least 1, got $WALK_MAX"
fi

STATIC="$PKG/storybook-static"
BASELINES="$PKG/.storybook/baselines"
RESULTS="$PKG/test-results/story-shots"
A11Y_RESULTS="$PKG/test-results/story-a11y"
[[ "$MODE" == "a11y" ]] && RESULTS="$A11Y_RESULTS"
[[ "$MODE" == "walk" ]] && RESULTS="$PKG/test-results/story-walk"

if [[ ! -f "$STATIC/index.json" ]]; then
  echo "story-shots: $STATIC/index.json not found; build the Storybook first" >&2
  exit 1
fi
if ! docker info >/dev/null 2>&1; then
  echo "story-shots: Docker is not running; the baselines are made and checked in a Linux container" >&2
  exit 1
fi

[[ -z "${STORY_SHOTS_PREFLIGHT:-}" ]] || exit 0

# Pull the image anonymously the first time. Docker Desktop's credential helper
# wants the login keychain, which a non-interactive shell cannot reach, and the
# image is public. A config with no credential settings avoids the helper, but
# also drops the active context (Colima's or OrbStack's, say), so the pull pins
# a local socket endpoint. Only the pull is touched: `docker run` below finds
# the image locally and uses the user's own config.
pull_image() {
  local host="${DOCKER_HOST:-}" config
  [[ -n "$host" ]] || host="$(docker context inspect --format '{{.Endpoints.docker.Host}}' 2>/dev/null || true)"
  case "$host" in
    unix://* | npipe://*) ;;
    # A remote (tcp/ssh) context keeps its TLS material in the user's config.
    *) docker pull --quiet --platform "$PLATFORM" "$IMAGE" >/dev/null; return ;;
  esac
  config="$(mktemp -d)"
  printf '{}' > "$config/config.json"
  local status=0
  DOCKER_HOST="$host" DOCKER_CONFIG="$config" docker pull --quiet --platform "$PLATFORM" "$IMAGE" >/dev/null || status=$?
  rm -rf "$config"
  return $status
}
# Pull when the image is missing, or cached for another platform (a native
# arm64 copy on Apple silicon, say), which docker run would otherwise pull with
# the user's config. Inspect keeps the variant (v8) apart; platform_matches
# compares with or without one.
cached="$(docker image inspect --format '{{.Os}}/{{.Architecture}}{{with .Variant}}/{{.}}{{end}}' "$IMAGE" 2>/dev/null || true)"
platform_matches "$cached" "$PLATFORM" || pull_image

# Only the screenshot modes read or write baselines.
BASELINE_MOUNT=()
if [[ "$MODE" == "check" || "$MODE" == "update" ]]; then
  mkdir -p "$BASELINES"
  BASELINE_MOUNT=(-v "$BASELINES:/baselines")
fi
rm -rf "$RESULTS"
mkdir -p "$RESULTS"
A11Y_MOUNT=()
if [[ -n "$WITH_A11Y" ]]; then
  rm -rf "$A11Y_RESULTS"
  mkdir -p "$A11Y_RESULTS"
  A11Y_MOUNT=(-v "$A11Y_RESULTS:/a11y-artifacts" -e "WITH_A11Y=1" -e "A11Y_DIR=/work/a11y-results")
fi

echo "story-shots: $MODE${WITH_A11Y:+ and a11y} run of $PKG in $IMAGE ($PLATFORM)"
# The runner and the Storybook are mounted read-only and copied into the
# container, which installs its own @playwright/test: the host's node_modules
# may hold another platform's binaries. The npm cache is a named volume, so only
# the first run downloads it. Only the baselines and results directories are
# writable.
status=0
# Outlive the container: bash runs a trap only once `docker run` returns, and
# without one it would die at once and leave the container running. On a signal
# bin/story-shots.js stops the container, and holds its lock until this exits.
trap 'exit 143' INT TERM HUP
docker run --rm --name "${STORY_SHOTS_CONTAINER:-story-shots-$$}" --platform "$PLATFORM" --ipc=host \
  -v "$RUNNER:/runner:ro" \
  -v "$STATIC:/storybook:ro" \
  ${BASELINE_MOUNT[@]+"${BASELINE_MOUNT[@]}"} \
  -v "$RESULTS:/artifacts" \
  ${A11Y_MOUNT[@]+"${A11Y_MOUNT[@]}"} \
  -v "story-shots-npm-cache:/root/.npm" \
  -e "MODE=$MODE" \
  -e "STORY_INCLUDE=$INCLUDE" \
  -e "STORY_EXCLUDE=$EXCLUDE" \
  -e "SETTLE_MS=$SETTLE_MS" \
  ${SHOT_WORKERS:+-e "SHOT_WORKERS=$SHOT_WORKERS"} \
  ${WALK_MAX:+-e "WALK_MAX=$WALK_MAX"} \
  -e "PLAYWRIGHT_VERSION=$PLAYWRIGHT_VERSION" \
  -e "AXE_VERSION=$AXE_VERSION" \
  -e CI=1 \
  "$IMAGE" \
  bash -c '
    set -euo pipefail
    mkdir -p /work/baselines
    cp /runner/* /work/
    cd /work
    npm init -y >/dev/null 2>&1
    npm pkg set type=module >/dev/null 2>&1
    packages=("@playwright/test@$PLAYWRIGHT_VERSION")
    if [[ "$MODE" == "a11y" || -n "${WITH_A11Y:-}" ]]; then packages+=("axe-core@$AXE_VERSION"); fi
    npm install --silent --no-audit --no-fund --prefer-offline "${packages[@]}"
    UPDATE=""
    if [[ "$MODE" == "check" || "$MODE" == "update" ]]; then
      # Both screenshot modes start from the committed baselines. --update
      # rewrites only a shot that no longer matches, or is missing, so an
      # untouched story keeps its file byte for byte.
      cp -r /baselines/. /work/baselines/
      if [[ "$MODE" == "check" ]]; then UPDATE="--update-snapshots=none"; else UPDATE="--update-snapshots=changed"; fi
    fi
    : > /work/shots.txt
    set +e
    STORYBOOK_DIR=/storybook BASELINE_DIR=/work/baselines ARTIFACTS_DIR=/work/test-results SHOTS_LIST=/work/shots.txt \
      npx playwright test -c playwright.config.js $UPDATE
    status=$?
    set -e
    if [[ "$MODE" == "update" ]]; then
      cp -r /work/baselines/. /baselines/
      # A passing run deletes the baselines its filter covers that it did not
      # shoot: stories that are gone, or now skipped. Baselines outside the
      # filter are left alone. A failed run keeps what it wrote and deletes
      # nothing.
      if [[ $status -eq 0 ]]; then
        source ./prune.sh
        prune_baselines /baselines /work/shots.txt "$STORY_INCLUDE" "$STORY_EXCLUDE"
      fi
    fi
    if [[ "$MODE" == "a11y" || "$MODE" == "walk" ]]; then
      # One report per run: every failing story and theme, or every walked story.
      node aggregate-report.js "$MODE" /work/test-results
    fi
    if [[ -n "${WITH_A11Y:-}" ]]; then
      node aggregate-report.js a11y "$A11Y_DIR"
      cp -r "$A11Y_DIR/." /a11y-artifacts/
    fi
    cp -r /work/test-results/. /artifacts/ 2>/dev/null || true
    # The container runs as root. Give what it wrote to the owner of the
    # mounted results folder as the container sees it (the host made it, like the
    # baselines folder), so the next run can
    # replace it: that is the host user under rootful Docker, and root, which
    # maps to the host user, under a rootless engine. Docker Desktop remaps it
    # anyway.
    owner="$(stat -c "%u:%g" /artifacts)"
    chown -R "$owner" /baselines /artifacts /a11y-artifacts 2>/dev/null || true
    exit $status
  ' || status=$?

if [[ $status -ne 0 ]]; then
  # An empty report means the run broke before any story was scanned.
  if [[ "$MODE" == "a11y" || -n "$WITH_A11Y" ]] && grep -q '"violations"' "$A11Y_RESULTS/a11y-report.json" 2>/dev/null; then
    echo "story-shots: violations are in $A11Y_RESULTS/a11y-report.json" >&2
  fi
  exit $status
fi
if [[ "$MODE" == "walk" ]]; then
  echo "story-shots: the walk is in $RESULTS/walk-report.json and $RESULTS/walk/"
elif [[ "$MODE" == "update" ]]; then
  echo "story-shots: baselines written to $BASELINES; commit them"
elif [[ "$MODE" == "check" ]]; then
  echo "story-shots: every shot matches its baseline"
fi
if [[ "$MODE" == "a11y" || -n "$WITH_A11Y" ]]; then
  # `@storybook/addon-a11y` defaults every story to `test: 'todo'`, so a package
  # with the addon sets `test: 'error'` to fail on its violations.
  echo "story-shots: no story set to fail has WCAG A/AA violations; any others are in $A11Y_RESULTS/a11y-report.json"
fi
