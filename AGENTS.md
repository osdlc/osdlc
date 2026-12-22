# Working in osdlc/osdlc

- What holds for every library here: [packages/README.md](./packages/README.md).
- This repository's standards: [docs/planning/standards/](./docs/planning/standards/README.md).
  Follow them in every change.
- When you add or change a feature of a library, document it in that library
  in the same change: a short usage section in its `README.md`, and a page
  under its `docs/guide/` when it needs more than an example. See
  [S-document-features-as-added](./docs/planning/standards/S-document-features-as-added.md).
- To maintain a library, run `/craft:lib-maintain <package>`: it gathers the
  library's open issues and PRs, its twin's parity gaps and its consumers,
  plans the work, and once you pick the scope carries it out in PRs.
  `.claude/settings.json` enables `craft` from this repository's own
  marketplace. The code-host owners we control, searched for issues, PRs and
  consumers, are `osdlc` and `sksizer`.

## Code reviews

Review pull requests on GitHub, not with a local agent. Start a pull request
comment with `@claude review`, typed without the backticks, then an optional
focus (later lines count too). Write it as plain text: in backticks, a code
block or a quote it is ignored, and anywhere but the start of the comment it
gets a free-form answer instead of a review.

The `claude` workflow then runs `/craft:code-review` with the repository's
`ANTHROPIC_API_KEY` secret. It replies with a pull request comment, not a
GitHub review. It opens with **Claude review done**, or **Claude review
failed** followed by the error. It ends with a link to the run log and
`<!-- claude-review: done head=<sha> -->`, or `failed` in place of `done`.
Wait for that marker and check that `head` is your latest commit. Then
answer each finding, and fix the ones that are real.

Only logins in the repository variable `PR_AGENT_TRIGGER_USERS` can start a
review. A comment from anyone else, a bot token included, starts no run and
gets no reply, so ask the owner to post it.

Use a local review only when the workflow cannot run: your login cannot
trigger it, or the run or its reply shows an error, for example when the API
credits have run out. Say in the pull request that you reviewed locally, and
why.
