---
"@osdlc/repo-cleaner": minor
---

`status`, `plan`, `clean` and `cache` are commands of one `@osdlc/cli-tool` app ([osdlc/osdlc#1276](https://github.com/osdlc/osdlc/issues/1276)). Every flag keeps its name, value and default, and the exit codes are unchanged. The bare `repo-cleaner` still explains the phases on stderr and exits 2. What changed:

- Help is generated from the flags each phase declares. `repo-cleaner --help` lists the phases with one line each, where it printed the overview. `repo-cleaner <phase> --help` lists the phase's options and no longer ends with the list of phases or the risks; the risks are in `--allow`'s line. `--help --extended` is now the same as `repo-cleaner help <phase> --full`: the same reference, then every option, the exit codes (under `exit codes:`, each in the phase's own words, with the codes 22-25 every tool shares) and examples. `--remote` is shown as `--remote[=<name>]`.
- New `repo-cleaner help [phase] [--full] [--json]` and `repo-cleaner schema [phase]`, which prints each phase's flags as JSON Schema.
- A word that names no phase reads `repo-cleaner: unknown command '<word>'`, with a did-you-mean for a near miss and the usage line, where it read `"<word>" is not a phase: …`. A flag the parser refuses (`unknown option '--bogus'`) is followed by the phase's usage line, and its line starts `repo-cleaner:` rather than `repo-cleaner <phase>:`. The phases' own messages are unchanged.
- `--json` and `--output` are refused with exit 2, since each phase writes its own output; `--format` chooses its form, as before.
- `main` in `src/cli.ts` resolves to the exit code (a `Promise<number>`), and `createApp(deps)` returns the app.
