---
"@osdlc/markdown-link": patch
---

Fixed: a body scan and `stripCode` now read two kinds of deeply nested list in linear time: a line of many `- ` or `* ` markers before text, such as `- - - x`, and bare `>` lines after a list in a block quote. The time grew with the square of the markers, to about four seconds for 32,000 of them.

Fixed: `percentDecode` no longer turns a lone surrogate into U+FFFD. It leaves a string that holds one as written, so `mdLinkTarget` and a markdown link's `target` do not decode it either.

Docs corrected: what is blanked in `BodyLink.raw`, when an abandoned link's reason is `'code'`, that `isVaultLinkUrl` does not check for a scheme, and that `parseSize` is `Size::parse` in the Rust crate.
