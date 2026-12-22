---
'@osdlc/command-seam': patch
---

With `installGroupSignalForwarding`, a second signal that the host listens for no longer cancels the exit that the first one started. The host kept running, with every new `processGroup` run refused. It now exits with the first signal's code.
