---
"@osdlc/code-host": patch
---

Fixed: `getPr` reads a pull request's activity and its failing checks' annotations from the host the pull request is on. They went to gh's default host, the wrong one for a GitHub Enterprise repository.
