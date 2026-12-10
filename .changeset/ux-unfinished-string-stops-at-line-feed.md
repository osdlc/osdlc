---
"@osdlc/ux": patch
---

`stripControls` stops an unfinished OSC, DCS, SOS, PM or APC string before a line feed. Before, a string with no BEL or ST took the rest of the text, every line after it included. Now the lines after it stay, as they already did after an unfinished CSI.
