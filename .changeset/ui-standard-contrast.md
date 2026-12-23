---
"@osdlc/ui": patch
---

Fixed: the `standard` contrast setting changes the text and status ink colours again. A comment in `tokens.css` was not closed, so browsers skipped the rule after it.
