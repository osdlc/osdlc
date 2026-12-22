---
'@osdlc/ui': minor
---

Added: `DsCaptureBar`, a free-text capture field with a `#proposal` slot, a confidence readout, a row of key hints and events for Enter, Cmd+Enter, Escape, arrow keys and Tab. It is experimental. The `DCaptureBar` name works through the compat layer, and `migrate-ds.mjs` renames it.

Added: `app/assets/css/reading.css`, the reading styles for rendered markdown under `.md-reading`, moved from `@osdlc/markdown-ui`. Import it as `@osdlc/ui/app/assets/css/reading.css`.
