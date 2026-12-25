---
'@osdlc/agent-call': patch
---

Fixed: `agent-call run` refuses three kinds of spec path that it used to accept: a link that leaves `--root` by a `..` after another link in its target, a link that cannot be resolved, and a path whose real path is too long to name or names nothing though the file opens.
