---
"@osdlc/package-checks": patch
---

A `## ` line inside a fenced code block no longer cuts the release notes `first-release` takes from the CHANGELOG, or stands in for the notes of another version.

`unpublished` and `publish` leave out a crate whose `publish` list does not have `crates-io`, and `first-release` refuses it before it publishes. cargo would have sent it to the other registry.
