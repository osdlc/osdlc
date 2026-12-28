---
'@osdlc/workstation-cleaner': minor
---

Added: `workstation-cleaner setup` asks on the terminal which folders hold your
code, as many as you type, shows the list, and saves it once you say yes.

- Saying no, or skipping the question, saves nothing. You can also keep the
  default and not be asked again.
- `setup --all` asks what the config answers already, to add or remove folders.
- With no terminal and no flag it exits 2 and names the flags to use.
