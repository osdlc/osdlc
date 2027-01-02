---
'@osdlc/workstation-cleaner': minor
---

Added: `workstation-cleaner setup` saves the folders that hold your code as
`targets` in the config file, for a program or a script to call.

- `setup --format json` prints the questions, whether each is answered, the
  value now, the default, and the JSON Schema of an answer.
- `setup --answers <file>` (`-` for stdin) saves the answers. A key left out
  stays unanswered, and the default, `[]`, declines the question.
- Only the keys answered change. A folder that does not exist, a relative path,
  the home folder and a config that is not valid are refused with exit 2, and
  nothing is saved.
