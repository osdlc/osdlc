---
'@osdlc/code-host': minor
---

The GitHub adapter works with gh 2.4.0 and later and gives the same result on
every release: a test runs `listPrs`, `listPrDetails`, `getPr`, `createPr`,
`mergePr`, `setDraft`, `updateBranch` and the other calls with gh 2.4.0, 2.23.0,
2.45.0, 2.46.0 and 2.106.1 against a fake GitHub API, from a clone as the
adapter runs (`pnpm --filter @osdlc/code-host run test:gh-releases`), and CI
runs it. Through `@osdlc/typed-gh`, reading, listing, creating and merging
pull requests and updating their branch go through `gh api`. `mergePr`,
`setDraft` and `updateBranch` follow current gh on every release: a PR already
in the state asked for is left alone. A `createPr` whose answer names no pull
request now says "GitHub answered a pull request URL naming no PR". A test
fake that answered `gh pr list`, `gh pr view`, `gh pr create`, `gh pr merge`
or `gh repo view` for the adapter must answer its `gh api` calls instead;
`fakeGitHub` from `@osdlc/typed-gh/testing` does.
