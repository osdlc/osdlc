---
"@osdlc/cli-tool": minor
---

A command may declare `all` as its own flag, such as a scope that takes in everything. `--all` is then that command's: it is parsed into the command's flags, listed once in its help and its input schema, and is no longer a usage error without `--help`. `--help --all` still shows the full help. Every other builtin, and a global flag named `all`, is still refused.

A list flag with `valueAfterEquals` is shown in generated help as `--name[=<value>]`, as `defineCli` shows it, and the app no longer reads the word after a bare `--name` as its value when it looks for `--help`: `tool cmd --remote --help` shows the help instead of running the command.
