---
"@osdlc/typed-git": patch
---

Fixed: `parseRemoteUrl`, `parseRemoteRepo`, `readRemote` and `remoteOwnerRepo` read the host of a `scheme://` remote from after the last `@` before the path. When a user or password held an unescaped `@`, the text after the first one was read as part of the host, so a tool that shows the host could show a piece of the password. If you kept or shared such output, replace that password.
