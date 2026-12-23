---
"@osdlc/wayfinder": patch
---

Fixes, and corrections to the README, guides, help and comments.

- A listing stopped part-way (Ctrl-C of `way serve`, a tab closed during a refresh, quitting the terminal UI) no longer replaces the saved listing, and neither does one read before a setting or trust changed.
- The web page sends what a row showed with a run, and `way serve` refuses a task that runs something else now. It could run the new command when another `way` had listed in between. In the terminal UI, the argument line refuses such a task too.
- `way run --cached` runs one of two tasks with the same id by its line, and `way run '/review [pr-number]'` takes the line `way list` prints for a skill.
- `way trust --untrust` and `--untrust-all` work for a repository whose directory is gone, and `--untrust` when a config file will not parse. It still names a rule in your user config that trusts the repository.
- A config file that starts with a byte order mark is read, and `clean` recognizes it. `config set` and `config explain` say when a project's `runners.timeout` does not count because it is above yours, and `config set --user`, `config unset --user` and `clean` say when a relative `WAYFINDER_CONFIG` is ignored.
- `way serve` no longer stops the browser it opened after 10 seconds or on Ctrl-C. A saved runner order applies at once to the listing it holds or is reading, whose ages are now right. Over HTTP, an id two tasks share answers 422 and a bad `--depth` 400. `list --progress` lines follow the filters.
- Terminal UI, keys: two keys read at once no longer run a task twice or run one after `^C`; an arrow key split between two reads, or an Alt+arrow sent with two escapes, no longer quits; quitting while a task is checked runs nothing. A lone `esc` now takes effect after 50 ms.
- Terminal UI, screen: `[` and `]` keep runners that are not shown in `runners.order`; quick settings edits are all saved; the whole settings screen can be reached on a short window; the reason a saved row did not run stays on screen; long typed text shows its end; backspace deletes a whole emoji; a tab that disappears falls back to `all`; the trust question is always on screen; Page Down skips no row when failed runners are listed.
- Web page, list: `/` can be typed in the argument bar and the settings; arrow keys skip collapsed groups; a refresh redraws every change, keeps the focused row and falls back to `all` when the selected runner is gone; Enter uses the text just typed; Shift+Enter with nothing marked runs nothing, and held or pressed twice asks for one run; a redraw no longer ends a drag or takes the focus from a row's buttons; a failed first load leaves no spinner.
- Web page, runners and settings: dragging keeps runners the page does not show in `runners.order`; the picker's sort and its count of runners turned off are right; an edit made during Save is kept, and so are the focus and a typed path; a failed trust grant is shown in the dialog, and a failed order reset keeps the order. Direction and control characters are replaced everywhere they are shown.
