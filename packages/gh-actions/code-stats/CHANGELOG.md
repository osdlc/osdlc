# code-stats

## Unreleased

- First version. Runs `@osdlc/code-stats diff` (0.4.0 by default) on a pull
  request's `base...head`, writes the table to the job summary, and keeps it in
  one comment that each push edits. A pull request from a fork gets the job
  summary only.
- Published to the GitHub Marketplace as `osdlc code-stats`, from
  [osdlc/code-stats-action](https://github.com/osdlc/code-stats-action):
  `uses: osdlc/code-stats-action@v1`.
