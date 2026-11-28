---
"@osdlc/workstation-cleaner": patch
---

A descriptor command runs from the home folder, so a command argument or `env` value that is not built from `{path}` is now refused when it has a `/` or `\` in it, such as `Library/Caches`, `--dir=dev/x` or a URL. Plain words such as `cache`, `.cache` or `--all` are still allowed. The README now says these checks catch paths, not every folder name, and that a descriptor's command is code you trust, like a plugin.
