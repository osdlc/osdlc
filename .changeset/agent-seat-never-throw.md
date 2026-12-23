---
'@osdlc/agent-seat': patch
---

Fixed: parts that are documented never to throw did, when the command runner threw. A real runner throws on a NUL byte in `cwd`, which reached `tmux` and `orca`. `send`, `capture`, `close` and `interrupt` on `tmux`, `send` and `find` on `orca` and `jetbrains`, and `send`, `find` and `close` on `vscode` now report the failure in their own return value. So does `harnessNativeSend`, for a NUL byte in the text or the id. When the VS Code transport throws, `available()` is false and the reason for a failed focus is `host-unavailable`, not `failed`.

Fixed: in a process whose own folder was removed, `harnessNativeSend` and the `jetbrains` host's calls to the IDE run in the temporary folder. They ran in the removed one, or threw before they ran. `available()`, `onPath` and `harnessAvailable` threw there too, when Node had not read the folder's path before.

Fixed: an IDE registry file whose `pid` is 0 or negative is not taken for a running IDE.

Docs: `cmux` binds a session id through the workspace's description, and its `close` can fall back to the folder's one agent workspace. Corrected as well: which hosts use `focus: false`, what `find` on tmux returns without an id, which commands the package runs, and several comments.
