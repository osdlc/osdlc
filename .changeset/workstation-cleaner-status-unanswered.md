---
'@osdlc/workstation-cleaner': minor
---

Added: `workstation-cleaner status` says when no targets are set, so it used
the folder you are in, and names `setup`.

- The line goes to stderr, and the exit code does not change. It is gone once
  `targets` is in the config, `[]` included, and not there while the only config
  is one that is not read.
- `status --format json` has a new `unanswered` list: `["targets"]`, or `[]`.
