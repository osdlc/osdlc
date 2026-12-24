---
"@osdlc/cli-tool": patch
---

`wrapText` closes a fenced block only with a fence of the same character, at least as long and with nothing after it. Before, a line such as ` ```js ` inside a block, or a shorter fence inside a longer one, ended the block, and the lines after it were joined and filled as prose. Backticks with another backtick later on the line, such as ` ```a``` `, are inline code, as in CommonMark, and no longer open a block. Help text and epilogues that `defineCli` and the command model wrap get the same fix.
