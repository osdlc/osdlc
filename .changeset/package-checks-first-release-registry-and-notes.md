---
"@osdlc/package-checks": patch
---

A `## ` line inside a fenced code block no longer cuts the release notes `first-release` takes from the CHANGELOG, or stands in for the notes of another version.

`unpublished` and `publish` leave out a crate whose `publish` list names only other registries, and `first-release` refuses it before it publishes. Before, `first-release` could send such a crate to the other registry.

`first-release` always publishes to crates.io. It no longer follows a default registry set in cargo's configuration, and it takes a crate whose `publish` list has `crates-io` and another registry.
