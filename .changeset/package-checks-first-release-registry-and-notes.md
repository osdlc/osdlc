---
"@osdlc/package-checks": patch
---

A `## ` line inside a fenced code block no longer cuts the release notes `first-release` takes from the CHANGELOG, or stands in for the notes of another version.

`unpublished` and `publish` leave out a crate whose `publish` list names only other registries, and `first-release` refuses it before it publishes. cargo sends a crate whose list names one registry to that registry. `first-release` now names crates.io to cargo, so it also publishes a crate whose list has `crates-io` and another registry, and does not follow a default registry set in cargo's configuration.
