---
"@osdlc/app-frame": patch
---

Fixed: a panel moved to another region stays there after a reload when the host sets `appConfig.shell.storagePrefix`. The moves were saved under the host's prefix but read under `frame`, because they were read at import, before the prefix was set.
