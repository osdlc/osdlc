---
"@osdlc/ref-lease": patch
---

`fetchRef` and `fetchNamespace` retry a fetch that fails because another process has the file of the same object open. On Windows two fetches of one commit into one repository could collide there, and one failed with `unable to write file .git/objects/…: Permission denied`.
