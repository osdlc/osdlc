---
"@osdlc/cli-tool": minor
---

A command may declare `all` as its own flag, such as a scope that takes in everything. `--all` is then that command's: it is parsed into the command's flags, listed once in its help and its input schema, and is no longer a usage error without `--help`. `--help --all` still shows the full help. Every other builtin, and a global flag named `all`, is still refused.

`fullHelpAlias` on `defineApp` names another word that, after `--help`, asks for the full help as `--all` does: `fullHelpAlias: 'extended'` makes `tool cmd --help --extended` the same as `tool help cmd --all`, read from the same flag positions as `--help` and answered as JSON under `--json` or `--output json`. Without `--help` it is a usage error. A command or global flag may not declare it.

`foreignFlags` on a command maps a flag it does not take to the message to refuse it with, in place of "unknown option", so a flag of a sibling command can say where it belongs. The flag is not declared, so help and the input schema do not list it.

An interactive command no longer lists `--json` and `--output` in its help or its input schema, and no longer accepts `--output text`, which it ignored. `--json`, `--output json` and `--output jsonl` are still refused with exit 2, as "is interactive and has no JSON form".

A list flag with `valueAfterEquals` is shown in generated help as `--name[=<value>]`, as `defineCli` shows it, and the app no longer reads the word after a bare `--name` as its value when it looks for `--help`: `tool cmd --remote --help` shows the help instead of running the command.
