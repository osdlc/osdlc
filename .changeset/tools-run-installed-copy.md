---
"@osdlc/code-stats": patch
"@osdlc/markdown-contract": patch
"@osdlc/markdown-vault-astro": patch
"@osdlc/pr-update": patch
"@osdlc/repo-cleaner": patch
"@osdlc/rule-review": patch
---

Security: the installed command no longer hands off to the copy of this package in the `node_modules` of the repository you stand in, so a repository cannot choose which copy of the tool runs. To run the version a project pins, start the command there with `npx --no-install` or `pnpm exec`. `dev link` works as before.
