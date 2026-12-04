---
'@osdlc/workstation-cleaner': patch
---

A row ticked on the web page and left out by the dry run is named in the clean's result and receipt, under Skipped or left out with its reason, instead of being missing. The docker plugin's `delete` reports what it came to: removed, already gone, or the bytes `docker builder prune` freed.
