---
type: decision
state: accepted
created: 2026-12-07
---

# The library joins gh's pages itself, with no `--slurp`

## Decision

- Paged reads run `gh api --paginate` without `--slurp`, and `parseJsonPages`
  reads the output as JSON values printed one after another.
- gh 2.45 and later splice REST array pages into one array on the bytes. An
  empty first page leaves `[,…`, so the one comma at the start of an array is
  dropped. No valid JSON starts that way.
- A gh that refuses a flag, command or `--json` field stays failure kind
  `exit`, with a message and hint that say it may be too old.

## Why

- `--slurp` is new in gh 2.48 (April 2024). Debian's and Ubuntu's own gh
  packages are 2.4.0 to 2.46.0, so paged reads failed there.

## Cost

- Under gh 2.45 and later, a REST call that fails after some pages leaves
  output that does not parse. `api` then has no `body`, where `--slurp` gave
  the pages read and the error.
- Output cut between two pages parses. So a run flagged `outputIncomplete` is
  not read.
- gh 2.45 and later cannot splice REST pages whose bodies end in a newline:
  such output does not parse, so the read fails. api.github.com's bodies do
  not.
