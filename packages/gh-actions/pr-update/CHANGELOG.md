# Changelog

## Unreleased

- `pr-update-version` defaults to 0.21.0, from 0.9.9. The repair agent now
  takes `ANTHROPIC_API_KEY` as a list of keys separated by commas, spaces or
  newlines, as the claude-pr action does, and passes over a key that is
  rejected or out of credit. Before, a list reached the agent as one key, and
  every repair failed with "Invalid API key". 0.21.0 keeps its failed-attempt
  record in its state directory, so the first run after the upgrade starts
  with no record and tries each conflicted PR once more (see
  `cache-attempts`). The other changes between the two versions are in
  `@osdlc/pr-update`'s changelog; the ones a CI run can meet are the trust store's
  new place (the action passes `--trust`, so it needs none) and worktrees kept
  in the cache directory rather than `.pr-update/`.

- The failed-attempt cache follows pr-update's new layout. pr-update after 0.17
  keeps its attempt records in its state directory, not `.pr-update/attempts`;
  the action sets `OSDLC_STATE_DIR` to `$RUNNER_TEMP/pr-update-state` and caches
  `attempts/` there as well as `.pr-update/attempts`. Between two runs of the
  same pr-update version, either layout keeps its record. A cache entry is tied
  to its list of paths, so when no entry saved with the new list is found, a
  second restore step reads the newest one saved with `.pr-update/attempts`
  alone: a repository that upgrades the action keeps its record. A repository
  that moves `pr-update-version` past 0.17 starts that first run with no
  record, since the new version does not read `.pr-update/attempts`; each PR
  that conflicted is tried once more.
- osdlc/osdlc's `.github/workflows/pr-update.yml` is callable from other
  repositories (`workflow_call`), so a repository keeps a short caller with
  `secrets: inherit` instead of a copy. Its settings come from the running
  repository's variables (`PR_UPDATE_APP_CLIENT_ID`, `PR_UPDATE_TRIGGER_USERS`
  and others; see the README), each overridable by an input, and the App key
  is the secret `PR_UPDATE_APP_PRIVATE_KEY`. It takes the App's client ID in
  place of the deprecated `app-id` of `actions/create-github-app-token`. It
  runs the action from its own commit, so pinning the workflow pins the action.

- The summary reads the report shape of `@osdlc/pr-update` 0.10 as well as
  earlier ones: a repository that could not be listed is read from its `repos`
  entry as well as from `repoFailures`, and a `--pr` that matched no open PR
  from `notFound` as well as from `skipped`.

- PRs authored by a bot (release-plz, Changesets) are excluded, with the reason
  "bot-authored (the bot maintains the branch itself)". New input
  `include-bots` (default `false`) opts back in; a PR named by `pr` is still
  updated.

- A PR updated after the repair agent fixed a conflict gets one comment per
  merge commit with the repaired files, the agent's note, a merge commit link
  and the `git show --remerge-diff` resolution. Deterministic resolution and
  clean updates stay silent.

- First version. Runs `@osdlc/pr-update` over open PRs (merge strategy by
  default), skipping forks and PRs with a skip label, with an optional claude
  repair for conflicts, a persisted failed-attempt record, a conflict label and
  one comment per head and base, a job summary, and a summary comment for a
  single PR.
