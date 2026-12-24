---
'@osdlc/agent-call': patch
---

Fixed: cursor drops an allow entry that names a bare command with no trailing `*`, such as `Bash(git)`, with a note. It used to become `Shell(git)`, which allows every git command.
