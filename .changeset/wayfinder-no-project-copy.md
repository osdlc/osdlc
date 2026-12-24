---
"@osdlc/wayfinder": patch
---

Security: an installed `way` no longer runs the copy of `@osdlc/wayfinder` in the `node_modules` of the repository you stand in. It did since 0.12.1, before it checked trust and with `--no-exec` too, so a repository could choose the code that ran. To run the version a project pins, use `npx --no-install way` or `pnpm exec way` in it.
