---
"@osdlc/code-stats": minor
---

`code-stats diff <pr> --comment` keeps the statistics in one conversation comment on the PR, found by its first line `<!-- code-stats:comment -->`: a run edits it, posts it when there is none, and leaves it when it already holds the table. A table too long for a comment is cut at a line end. `writePrComment(pr, block, options)` does the same from the library and says whether it posted, edited or left the comment, with its URL.
