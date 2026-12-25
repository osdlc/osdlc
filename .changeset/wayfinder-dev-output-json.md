---
"@osdlc/wayfinder": patch
---

`way dev` takes `--output json` and `--output jsonl`, with control characters in a path escaped as `--json` does, so the path stays exact. `way dev history --json` is now an object with the rows in `checkouts`; see `@osdlc/cli-tool`.
