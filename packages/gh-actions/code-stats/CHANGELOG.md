# code-stats

## Unreleased

- First version. Runs `@osdlc/code-stats diff` (0.3.3 by default) on a pull
  request's `base...head`, writes the table to the job summary, and keeps it in
  one comment that each push edits. A pull request from a fork gets the job
  summary only.
