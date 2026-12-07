---
'@osdlc/markdown-contract': patch
---

Strict order now reports two required sections in swapped order when an absent optional section is declared before them ([#1222](https://github.com/osdlc/osdlc/issues/1222)). A section that jumps ahead records every required section it passes, and is reported as out of order when one of them comes later. A required section that is simply absent is now only `structure/section-missing`, without an extra `structure/section-order` on the section after it.
