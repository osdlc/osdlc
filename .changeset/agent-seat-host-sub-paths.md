---
"@osdlc/agent-seat": minor
---

New sub-paths `@osdlc/agent-seat/cmux`, `/herdr`, `/otty`, `/tmux`, `/wezterm` and `/window` hold each host's argv builders and reply parsers, as `/orca` and `/herdr-app` already do. They import neither zod nor the root of `@osdlc/detect-harness`, so a command-line tool that only borrows them loads faster. The package root exports what it did.
