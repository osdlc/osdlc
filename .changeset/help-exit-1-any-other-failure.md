---
"@osdlc/wayfinder": patch
"@osdlc/markdown-contract": patch
---

The exit 1 line in `--help --full` ends with "or any other failure" for wayfinder's `clean` and `query` and markdown-contract's two commands that word it, since any thrown error also exits 1. With `@osdlc/cli-tool`'s shared-code wording, that line replaces the shared one instead of sitting beside it.
