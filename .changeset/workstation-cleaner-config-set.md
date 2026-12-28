---
'@osdlc/workstation-cleaner': minor
---

Added: `workstation-cleaner config set <key> <value>` saves one setting in the
config file, and `config unset <key>` removes one, so its default applies again.

- The key is a top-level setting, such as `idleHours`, or
  `plugins.<name>.<setting>`. A name or a value that does not fit is refused
  with exit 2, and nothing is saved.
- `plugins.<name>.package` decides which code runs, so it is changed only in
  the file itself.
