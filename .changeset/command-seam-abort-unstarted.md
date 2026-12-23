---
'@osdlc/command-seam': patch
---

Aborting an async run whose binary could not be started no longer sends a signal. The child has no pid, but Node.js still signalled whatever number its process handle held, which is unset memory on Node.js 22. When that number was 0, the `SIGTERM` went to the host's own process group: the host, its siblings and, on CI, the runner.
