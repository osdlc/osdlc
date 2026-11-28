---
"@osdlc/workstation-cleaner": patch
---

A descriptor command runs from the home folder, so a command argument that is not built from `{path}` is refused when it is `.` or `~`, or starts with `./`, `.\`, `~/` or `~\`, as is an option's value after `=`, such as `--dir=.`. An `env` value not built from `{path}` is refused when it is absolute, such as `GOCACHE: /`, or one of those relative or `~` paths. `stamp-version` now also writes the version range in the podman example and the plugin guide, so a release moves them with the version.
