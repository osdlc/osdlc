---
"@osdlc/pr-update": minor
---

On Windows, pr-update now checks who owns a folder and who can write to it before it works in it or deletes from it, as it does on macOS and Linux. It reads the folder's access list with the Windows PowerShell that ships with Windows. A clone directory, managed clone, found checkout or worktree folder that another account can write to is refused, and the message names the account and the `icacls` commands that take the access away. The default folders under your user profile pass. A checkout or clone directory made at the top of a drive, such as `C:\src`, is usually open to every signed-in user, so it is now refused until you run those commands.
