---
'@osdlc/pr-update': patch
---

Fixed: on GitHub, the project root's pull requests are listed from the repository `--remote` names. Before, gh chose between the clone's remotes, so with a remote named `upstream` and the default `--remote origin` the upstream's pull requests were listed as `origin`'s.

Added: `CodeHostTarget` has `remote`, set for the project root, and `selectedCodeHostFor` takes `resolveAlias`.
