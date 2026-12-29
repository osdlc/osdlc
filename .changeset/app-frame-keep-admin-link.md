---
"@osdlc/app-frame": patch
---

The "Web access" settings section keeps the host's `adminLink` setting, new in the `web-access` crate 0.8, when it saves another one. `WebAccessStatus` and `WebAccessConfig` have it as an optional field.
