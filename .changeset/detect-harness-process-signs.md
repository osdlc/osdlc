---
'@osdlc/detect-harness': minor
---

`harnessOfCommand(argv)` says which harness a running process is, from its command line, and `processRecordPath` says where a harness keeps its file about a running process.

Each harness in `LOCATIONS` has a `process` entry (`ProcessSigns`): the names its process runs under, a marker a common name also needs (Cursor's `agent` needs an argument under `/cursor-agent/versions/`), and the first arguments of processes that carry the name and run no session (`codex app-server`, `claude mcp`, `opencode serve`, `pi install`). `harnessOfCommand` reads them and returns the harness id or null. Antigravity has no entry.

Claude Code has a `processRecord` entry (`ProcessRecord`): the JSON file it keeps for each running process and the keys that hold the session id, the process id and the start time. `processRecordPath(harness, pid, ctx)` resolves it, under the home and environment given. This package does not read the file.

All of these are experimental: the signs and the file were seen on macOS only.
