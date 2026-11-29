---
"@osdlc/workstation-cleaner": patch
"@osdlc/repo-cleaner": patch
---

workstation-cleaner explains its held, refused, skipped and failed states. Each plugin has a `legend` of its codes (title, what it means, what to do with the exact flag), and the core keeps an explanation on objections, held rows (`heldBecause`), detect notes, dropped rows and receipt steps (`ExplainedError`). `report` and `serve` fold each one under its row and end with a "What these mean" card. What a row tells you to type is checked against the plan: an `--allow` covers every row with that code, so a step given for one row adds a `--spare` for each other row it would run, or points to `clean -i`, and a step that would not run its row is left out. Every id, path and branch name in a step is shell-quoted (`shellQuote`), so a name such as `topic$(id>PWNED)` cannot run as a command when pasted. On macOS and Linux a word with a backslash is quoted too, since a POSIX shell drops a bare one. `legendEntry` and `shellQuote` are exported from `/plugin`.

The terminal text is unchanged, except:

- `clean -i` allows a protest only for the row it asked about (a yes no longer allows the same code on every ticked row). A ticked row left out because of a no is listed as `not-allowed`, in the preview and the receipt.
- `clean --plan <file> -i` asks about the protests as they are now, not as the saved plan saw them.
- A yes in `clean -i` covers only its row at delete time too: a row that gains the code while the delete prompt waits is dropped as `not-allowed` (`CleanOptions.grantedFor`).
- A failure that runs over several lines stays indented under its row in the receipt.
- The hints for a plugin left out for the home, or disabled, say that `--plugin` runs only the plugins it names, and name `plugins.<name>.outsideHome: true` first.
- A `needs --pick <id>` hint quotes an id that needs it.

repo-cleaner keeps each row's advice notes on its candidates, no longer suggests `git branch <name> 000…` for a gone worktree whose commit is not known, and its README describes the untracked-files fix the right way round.
