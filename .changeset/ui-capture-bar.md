---
'@osdlc/ui': minor
---

Added: `DsCaptureBar`, a free-text capture field with a `#proposal` slot, a confidence readout, a row of key hints and events for Enter, Cmd+Enter, Escape, Up and Down arrows and Tab. It is experimental. The `DCaptureBar` name works through the compat layer, and `migrate-ds.mjs` renames it.

Added: `app/assets/css/reading.css`, the reading styles for rendered markdown under `.md-reading`. Import it as `@osdlc/ui/app/assets/css/reading.css`.
