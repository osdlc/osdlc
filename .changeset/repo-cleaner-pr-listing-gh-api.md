---
'@osdlc/repo-cleaner': patch
---

GitHub pull requests are listed through `@osdlc/typed-gh`'s `prList`, which
reads them through `gh api` and works with gh 2.4.0 and later. A report that
names the listing command says `gh api`, not `gh pr list`. A test fake of `gh`
must answer the `gh api` calls; `fakeGitHub` from `@osdlc/typed-gh/testing`
does.
