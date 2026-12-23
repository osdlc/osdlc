---
'@osdlc/review-state': patch
---

Security: on Linux and macOS, outside a clone, the cache repository is a folder that belongs to the current user and that only they can open. A folder that another user made or can open is refused. Before, users who share a temporary folder shared one cache folder with a fixed name. This package no longer uses that old `review-state-git` folder there. You can delete it if no other tool of yours uses it.
