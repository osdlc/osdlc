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

Review pull requests on GitHub, not with a local agent. Comment `@claude review [focus]` on the pull request. The `claude` workflow runs `/craft:code-review` with the organisation's API key and posts the review on the pull request. Read the review there, answer each finding, and fix the ones that are real.

Use a local review only when the workflow cannot run, for example when the API credits have run out (the run or its reply shows the error). Say in the pull request that you reviewed locally and why.
