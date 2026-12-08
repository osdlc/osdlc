---
'@osdlc/code-host': patch
---

The GitHub adapter reads every page without `gh api --slurp`, so `listComments`
and `getPr`'s activity work with gh older than 2.48. A test fake that printed the
`--slurp` shape, one array of pages, must print the pages one after another.
