---
"@osdlc/workstation-cleaner": patch
---

The README states the platforms: macOS and Linux; Windows untested. It says what to expect on Windows today: the package installs and runs, but the plugins that check running programs refuse what they cannot check, since Windows has no `ps` or `lsof`, and the shipped descriptors have no Windows folders.
