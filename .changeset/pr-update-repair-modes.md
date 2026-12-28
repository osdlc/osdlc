---
"@osdlc/pr-update": minor
---

Two new ways for a repair agent to handle a rebase that stops on conflicts, so they can be compared with today's new session at each stop. `repair.session: resume` keeps one agent session for a PR and resumes it at each later stop. `on_rebase_conflict: handoff` gives the rest of the rebase to one session, which runs git itself; the result is pushed only when every commit is still there, in order, with its author and message, and only commits that conflicted were changed. Each `repaired` entry for a rebase stop now has `mode`, `stops` and, for a kept session, `session`. Nothing changes without the new settings.
