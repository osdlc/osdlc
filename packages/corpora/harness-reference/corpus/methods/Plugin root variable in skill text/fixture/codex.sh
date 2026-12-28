#!/bin/sh
# Shows what Codex sends the model for a plugin skill that names plugin variables, and what it makes
# of the same variable in the plugin's MCP settings. Usage: sh codex.sh [codex-binary]
set -eu
codex=${1:-codex}
here=$(cd "$(dirname "$0")" && pwd)
tmp=$(cd "$(mktemp -d)" && pwd -P)
model=
trap '[ -z "$model" ] || kill "$model" 2>/dev/null || true; rm -rf "$tmp"' EXIT
trap 'exit 1' HUP INT TERM # dash skips the EXIT trap when a signal ends the script

# Runs a command, keeps its output in $tmp/out, and shows everything it wrote when it fails.
run() {
  "$@" >"$tmp/out" 2>"$tmp/err" || {
    echo "failed: $*" >&2
    cat "$tmp/out" "$tmp/err" >&2
    exit 1
  }
}

export CODEX_HOME="$tmp/codex"
export NO_PROXY=127.0.0.1 no_proxy=127.0.0.1
mkdir -p "$CODEX_HOME" "$tmp/project"
: >"$tmp/requests"
node "$here/model.mjs" "$tmp/requests" "$tmp/port" &
model=$!
tries=0
until [ -s "$tmp/port" ]; do
  tries=$((tries + 1))
  [ "$tries" -le 50 ] || { echo "the stand-in model did not start" >&2; exit 1; }
  sleep 0.1
done

cat >"$CODEX_HOME/config.toml" <<TOML
model = "probe"
model_provider = "probe"
[model_providers.probe]
name = "probe"
base_url = "http://127.0.0.1:$(cat "$tmp/port")/v1"
wire_api = "responses"
TOML

echo "## version"
run "$codex" --version
cat "$tmp/out"
run "$codex" plugin marketplace add "$here/market"
for plugin in rootvar-native rootvar-standard; do
  run "$codex" plugin add "$plugin@rootvar-market"
done

echo "## MCP args after loading"
run "$codex" mcp list --json
node -e '
  const servers = JSON.parse(require("node:fs").readFileSync(0, "utf8"));
  for (const { name, transport } of servers)
    console.log(name, JSON.stringify(transport.args).replaceAll(process.argv[1], "<tmp>"));
' "$tmp" <"$tmp/out"

echo "## skill text in the model request"
for plugin in rootvar-native rootvar-standard; do
  run "$codex" exec --cd "$tmp/project" --skip-git-repo-check "Use \$$plugin:rootvar now." </dev/null
done
node "$here/report.mjs" "$tmp/requests" "$tmp"
