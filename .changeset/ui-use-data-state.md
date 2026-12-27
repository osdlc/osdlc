---
"@osdlc/ui": minor
---

Added: `useDataState` runs a read and gives `DsDataState` its `data`, `status` and `error`. The newest call wins, a refresh keeps the last answer on screen, a change of `sources` starts afresh, and a call that answers after the component is gone changes nothing.
