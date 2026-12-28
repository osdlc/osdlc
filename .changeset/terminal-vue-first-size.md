---
"@osdlc/terminal-vue": patch
---

Fixed: a view waits to fit until its element has held one size for two animation frames. A panel that was still opening could be a few pixels wide, so the shell started at about two columns and wrapped its first prompt.
