---
"@osdlc/system-model": patch
---

Security: a custom tool can no longer start a program through `ctx.runner(...)` when `allowExec` is false, as the documentation already said. A `parse` runner could during `runners.collect`, `collectAndCache` and `collectAndStore`, a hook manager's `hooks` reader could too, and a `describe` function could during `detect` when its tool declares a probe timeout. Such a call now fails as a missing binary would. The built-in tools check `ctx.allowExec` or are withheld, and were not affected.
