---
"@osdlc/workstation-cleaner": patch
---

The README, the shipped `.d.ts` comments and the error messages no longer name internal ids or tools a reader outside the repository cannot look up, and the README's links to the package's guides use absolute GitHub URLs, so they work on npm too. A descriptor command that names no folder is refused with `must name the checked folder, as a {path} argument or in env`, without the trailing `(D13)`.
