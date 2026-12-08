---
'@osdlc/pr-update': minor
---

A headless repair takes several API keys. The agent's key variable
(`ANTHROPIC_API_KEY` for claude, `OPENAI_API_KEY` for codex, `CURSOR_API_KEY`
for cursor) may hold a list separated by commas or whitespace, the format the
`claude-pr` action already takes. The keys are tried in order: one that is
rejected or out of credit is passed over with a notice that names it by
position, and is not tried again for the rest of the run. When every key is
dead the repair gives up with a note that says so, and later repairs start no
agent. Before this, a list was passed to the agent as one key, and every repair
failed with "Invalid API key". `interactive` and `terminal` mode give the session
the first key. New exports: `REPAIR_KEY_VARS`, `repairKeyRing` and
`HeadlessRepairOptions`, whose `keys` and `notice` `agentRepair` now takes.
