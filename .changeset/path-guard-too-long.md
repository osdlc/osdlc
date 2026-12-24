---
"@osdlc/path-guard": patch
"@osdlc/trust-repo": patch
"@osdlc/agent-seat": patch
"@osdlc/markdown-vault-bases": patch
"@osdlc/rule-review": patch
---

Security: a path no longer passes for another one through a link whose target holds a `..`, or through folders deeper than the operating system's path limit.

- `nodeGuard` and `nodeResolver` in `@osdlc/path-guard` read a `..` in a link's target as the OS does, on Linux and macOS. They folded it as text, so a file outside the root could count as inside. On macOS a real path now has the case each name has on disk.
- On Linux and macOS, a path that is, or whose links lead to one that is, too long for the operating system is `unresolvable`: `PathGuard.resolve` and `PathGuard.realPath` throw a `PathError` of that kind, `tryResolve` returns null and `contains` answers false. The part beyond the limit was read as missing. A `Resolver` of your own reports such a path with an error whose `code` is `ENAMETOOLONG`.
- `@osdlc/trust-repo` refuses a root that is or leads to such a path: every store method and the gate reject it with that `PathError`, and so does a policy with `paths` rules. A `paths` pattern like that matches nothing. In both cases above a folder could count as trusted because another one was. On macOS a grant made for a root typed in another case than the disk's no longer counts; run the tool's `trust` again.
- `@osdlc/agent-seat`, `@osdlc/markdown-vault-bases` and `@osdlc/rule-review` handle the new error: such a path is no other path's equal, lies outside the vault, and is not read.
