---
"@osdlc/ux": minor
---

Added: `stripEach`, experimental: a template tag for a line made of untrusted values. `` stripEach`${path}: ${error}` `` runs `stripControls` on each value on its own and leaves the template's text as written, so a value that ends in an unfinished escape sequence, such as `ESC ]`, cannot take the rest of the line. `stripEach({ newline: true })` returns a tag that cleans with those options.
