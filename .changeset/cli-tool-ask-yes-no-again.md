---
'@osdlc/cli-tool': patch
---

Fixed: on a terminal, `askYesNo` asks again when an answer is not yes, no or an empty line. Before, `sure` at a `[Y/n]` prompt was taken as no. When stdin is not a terminal, such an answer is still no.
