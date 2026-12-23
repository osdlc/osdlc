---
"@osdlc/trust-repo": patch
---

Fixed:

- `tighten`, which `trust` calls, changes the modes of the store's own folders and markers only. It used to set any other file or folder in the store directory to 0600, and to change the target of a symlink there.
- A `..` after a symlink is followed as the OS follows it, on Linux and macOS, in a root and in a `paths` pattern: `link/../app` is the `app` beside the link's target. It used to name the `app` beside the link, so a grant could land on another folder. If you trusted a path like that, check `list()`: the old grant is still on the folder beside the link. A `resolveRoot` passed to `expandTrustPath` can now be given a path that holds a `.`, a `..` or an extra `/`.
- The policy trims and checks a scope as the store does, and trims the keys of `policy.scopes`, so `'just '` finds the `just` rules. `policyDecision` and `trustDecision` now always throw a `TypeError` for a scope the store refuses, and so does `policyExecGate`, except with `flag: false`.
- A scope or repository key that holds a control character from U+0080 to U+009F is refused, as documented. A grant already made with one no longer counts; `untrustAll` removes such a scope's.
- In a `paths` glob, `**` matches a folder name that holds a newline, and `?` matches any one Unicode code point, such as 😀.
