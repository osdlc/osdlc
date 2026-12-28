---
"@osdlc/markdown-editor": patch
---

Fixed: `blockAt` finds the block when the position is right after its last character, and so do the `block` and `rects.block` of `anchorContext` and `readAnchors`. They gave null there, which is where the cursor sits while typing.
