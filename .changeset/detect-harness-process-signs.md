---
'@osdlc/detect-harness': minor
---

`harnessOfCommand(argv)` says which harness a running process is, from its command line.

Each harness in `LOCATIONS` has a `process` entry (`ProcessSigns`): the names its process runs under, a marker a common name also needs (Cursor's `agent` needs an argument under `/cursor-agent/versions/`), the first arguments of helper processes that carry the name (`codex app-server`), and for Claude Code the file it keeps per running process. `harnessOfCommand` reads them and returns the harness id or null; `HARNESS_PROCESS_NAMES` lists every name for a quick filter. Antigravity has no entry. All three are experimental: the signs were seen on macOS only.
