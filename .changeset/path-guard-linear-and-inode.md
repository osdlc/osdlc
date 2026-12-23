---
"@osdlc/path-guard": patch
---

Two fixes, and corrections to the README and TSDoc. Every `lexical` function and `PathGuard` method judges each path as before.

- `lexical.validateRelative` and `PathGuard.resolve` take time close to linear in the length of the path. `lexical.validateRelative` took time quadratic in a run of slashes or spaces, and every `PathGuard` method time quadratic in the number of segments, so an untrusted path of 100 kB could block the process for seconds. `contains` and `realPath` lose the quadratic cost too. On the real disk, each `..` behind an existing name still costs them a few filesystem calls, or some dozens when the end of the path is missing, so 100 kB of `a/..` can still take over a second.
- `openContainedFile` and `readContainedFile` compare the device and inode exactly. They compared them as numbers, which round above 2^53, so two files whose inodes differ only in the last digits passed as one.
- The docs say that `lexical.validateRelative` folds `\` to `/`, that a UNC server and share match in any case, that only `resolve` and `tryResolve` check Windows names, and that `escapes` also covers a `Resolver` answer that is not canonical.
