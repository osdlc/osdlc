---
"@osdlc/tiered-dirs": patch
---

Fixed: when a test process gets the test root instead of the real home.

- A file named `*-test.js` (or another JavaScript or TypeScript extension) run by `node --test` now gets the test root, as `*.test.js` and `*_test.js` do. Before, it resolved the real home.
- On Windows, a test counts as having moved its home when `USERPROFILE` names another directory and neither `APPDATA` nor `LOCALAPPDATA` still names the account's own folder. Before, `HOME` decided it, though `HOME` is not read there.
- A relative `HOME`, or one that spells the account's home another way (a trailing slash), no longer counts as moved, so the test root still applies.
- `systemBaseDirs` in a test process with an injected `platform` of the other path style no longer throws `RELATIVE_OVERRIDE` about the test root.

The `MISSING_BASE_DIR` message now names only the variable the platform reads: `USERPROFILE` on Windows, else `HOME`.
