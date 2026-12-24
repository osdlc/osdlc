---
"@osdlc/observe": patch
---

Fixed: three faults in the machine id.

- An id derived from the hostname, because the platform's own id could not be read, is no longer cached. One `ioreg` or `reg` that failed or timed out used to change the machine's id for good, and reconcile then took its earlier sessions for another machine's. Now a failed probe changes the id for that process and its children only; a session they record is still taken for another machine's. A hostname id cached before this release stays until the hostname changes or `~/.cache/sdlc/machine-id` is deleted. A machine whose platform id can never be read keeps its id and probes in each process that is not given one.
- `uninitialized` in `/etc/machine-id`, which systemd writes before a machine's first boot, no longer counts as an id. Every such machine got the same one. That id is no longer read from the cache either. A process that is given it in `OBSERVE_MACHINE_ID`, by a launcher started before the upgrade, keeps it.
- `machineId()` no longer throws on macOS when the working directory has been removed.
