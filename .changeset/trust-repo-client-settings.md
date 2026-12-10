---
"@osdlc/trust-repo": patch
---

The `origin` owner lookup in `@osdlc/trust-repo/git` sets `core.fsmonitor=false`, hooks off and the scrubbed config variables through typed-git's client `config` and `env` options, in place of a runner that rewrote each argv. git runs with the same settings.
