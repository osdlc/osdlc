# @osdlc/code-host

## [Unreleased]

## [0.12.0] - 2027-01-02

### Changed

- Updated dependencies:
  - @osdlc/typed-git@0.25.4

### Fixed

- 21d1aef: on GitHub, `selectCodeHost` acts on the repository `origin` names. In a clone that also has a remote named `upstream`, gh picked that one, so `createPr` and `prForBranch` could go to the upstream repository. In a fork's clone every call now goes to the fork, even where `gh repo set-default` names the upstream; to act on the upstream, pass `remote: 'upstream'`. With the `github` override and an `origin` that is not on GitHub, gh no longer looks for a remote that is: name it with `remote`.

  Changed: before a listing by `author` and the comment calls, `GithubCodeHost` looks its repository up once, so a remote that still has the name from before a rename works. A listing by `author` of a repository GitHub does not show is a `not-found` failure.

  Added: `GithubCodeHost` takes `repo` (`owner/name`) and `hostname`, and then never asks gh which repository the clone is. `selectCodeHost` takes `remote`, the remote whose repository the GitHub adapter acts on (default `origin`; another one that is missing or unreadable is a failure), and `resolveAlias`, which looks up the host behind an SSH config alias in it.

## [0.11.4] - 2026-12-29

### Fixed

- 8e78421: on GitHub, `postComment`, `updateComment` and `listComments` go to the host of the clone. They went to gh's default host, the wrong one in a clone of a GitHub Enterprise repository. The first of them on an adapter asks gh for the clone's repository, which is two more `gh` runs, and needs a token that may use GraphQL, as the adapter's other calls do. Like those calls, they no longer follow `GH_REPO`. A test fake that answers the comment calls must answer those too, as `fakeGitHub` does.

## [0.11.3] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/typed-gh@0.23.0

### Fixed

- eb4286e: `getPr` reads a pull request's activity and its failing checks' annotations from the host the pull request is on. They went to gh's default host, the wrong one for a GitHub Enterprise repository.

## [0.11.2] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/command-seam@0.16.2
  - @osdlc/typed-git@0.25.2

### Security

- 8bfe17a: this package's failures and auth checks no longer show a credential written into the `origin` URL, or a Forgejo token.

  - The user name, password and query of an `origin` URL show as `***`, in the `remote` check of `githubAuthChecks` and in `bad-remote` failures.
  - An `origin` URL with an `@` outside its user part, with a query, or with `user:password@` and no scheme is a `bad-remote` failure. So is the short form `git@host:owner/repo` with a second `@` or a query. GitHub and Forgejo repositories have none of these in their names.
  - `forgejoAuthChecks` drops line breaks from the token, as the adapter does, and leaves the token out of its `detail`.

  If you keep a token in a remote's URL and have shared the output of a tool that prints these checks, replace that token.

## [0.11.1] - 2026-12-23

### Changed

- 0858f70: Fixed, in the Forgejo adapter:

  - `getPr` and `listPrDetails` read every page of a PR's reviews. They read the first 30, the oldest, so a newer request for changes was missed.
  - `reviewDecision` keeps a reviewer's approval or request for changes when they comment later, and keeps a request for changes after a push. Either could turn `changes_requested` into `approved` when someone else had approved. An open request to a team gives `review_required`, as one to a person does, and your own pending review no longer does. Two verdicts are compared by time, also across a daylight saving change.
  - A review request and a pending review are no longer counted in `reviewCount` or listed in `activity`.
  - An inline comment's `location.line` is set. The adapter read a field Forgejo does not send. Replies share the `threadId` of the thread's first comment.
  - An edited conversation comment has its `editedAt`.
  - A PR or a list entry that Forgejo answers as `null`, one it could not load, is an `unreadable` failure. It threw a `TypeError`.
  - The `author` filter of `listPrs` and `listPrDetails` ignores case.

  Fixed, on both hosts: `prForBranch` prefers this repository's PR to one from a fork whose branch has the same name. It answered the newest.

  Fixed: `assemblePrFacts` gives `null` for `behind` and `ahead` on a PR from a fork. It measured the branch of the same name on `origin`, so a PR from a fork's `main` read as up to date.

  Fixed: on GitHub, `reviewCount` leaves out your own pending review.

  Fixed: a failed `gh auth status` check shows gh's problem line. It showed only `github.com`.
- Updated dependencies:
  - @osdlc/command-seam@0.16.1
  - @osdlc/config-layers@0.13.2
  - @osdlc/result@0.1.1
  - @osdlc/typed-gh@0.22.1
  - @osdlc/typed-git@0.25.1

## 0.11.0

### Minor Changes

- 176da96: The GitHub adapter works with gh 2.4.0 and later and gives the same result on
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

### Patch Changes

- Updated dependencies [176da96]
- Updated dependencies [60fdac3]
- Updated dependencies [725a2fe]
  - @osdlc/typed-gh@0.22.0

## 0.10.0

### Minor Changes

- d66636b: The Forgejo adapter's `mergePr` merges a pull request through
  `POST /repos/{owner}/{repo}/pulls/{index}/merge`. It threw
  `CodeHostUnsupported` before. It sends the method as `Do`, the head sha as
  `head_commit_id`, so Forgejo refuses a moved head in the same request, and
  `delete_branch_after_merge: false`. An empty `headSha` throws before any
  request. A refusal throws a `FailureError` whose message carries Forgejo's
  reason when the answer has one. A merge conflict's answer has none, so its
  message names only the status and git's output is in `detail`. A 404 (no
  such pull request, or a closed one) is `not-found`, with the adapter's own
  message, and a 405 or 409 is `http` with the status. A pull request merged
  already returns when its head is still the `headSha` given, and throws when
  it was merged with another head, which is stricter than `gh pr merge`. A 5xx
  reads the pull request too, and does not claim the merge failed when it
  cannot tell. `setDraft` stays unsupported.

### Patch Changes

- fb7c232: The Forgejo adapter reads each commit status's state from `status`, the field
  Forgejo's `CommitStatus` sends. It read `state` before, which only the combined
  answer around the list has, so every check on a real Forgejo read as pending:
  a caller waiting for checks waited for ever, and a failing check never read as
  failing. `getPr` now reads every page of the combined status, so a failing
  status past the first 30 is no longer missed. The mapping fails closed:
  `success`, `warning` and `skipped` pass, `failure` and `error` fail, and
  anything else, an empty or unknown value included, is pending.

## 0.9.0

### Minor Changes

- 6cec984: The Forgejo adapter's `createPr` opens a pull request through
  `POST /repos/{owner}/{repo}/pulls` and returns its number and web URL. It threw
  `CodeHostUnsupported` before. A pull request already open from the same head
  into the same base throws a `FailureError` whose failure has `kind: 'http'` and
  `status: 409`. A 404 is `not-found` with a message that names the head and the
  base. `draft: true` still throws `CodeHostUnsupported`, since Forgejo
  has no draft flag for a new pull request, and the adapter does not add a `WIP:`
  title prefix in its place.

## 0.8.11

### Patch Changes

- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
- Updated dependencies [0e9386e]
  - @osdlc/typed-git@0.25.0
  - @osdlc/typed-gh@0.21.1

## 0.8.10

### Patch Changes

- 9e23391: The GitHub adapter reads every page without `gh api --slurp`, so `listComments`
  and `getPr`'s activity work with gh older than 2.48. A test fake that printed the
  `--slurp` shape, one array of pages, must print the pages one after another.
- Updated dependencies [9e23391]
  - @osdlc/typed-gh@0.21.0

## 0.8.9

### Patch Changes

- Updated dependencies [fba8690]
  - @osdlc/typed-git@0.24.0
  - @osdlc/typed-gh@0.20.2

## 0.8.8

### Patch Changes

- Updated dependencies [9c11a22]
- Updated dependencies [34cba08]
- Updated dependencies [7c6766a]
- Updated dependencies [e4fd2d8]
- Updated dependencies [7d512a5]
- Updated dependencies [5561c33]
- Updated dependencies [bfb3e24]
- Updated dependencies [d232f10]
  - @osdlc/command-seam@0.16.0
  - @osdlc/config-layers@0.13.0
  - @osdlc/typed-git@0.23.0
  - @osdlc/typed-gh@0.20.1

## 0.8.7

### Patch Changes

- Updated dependencies [0b3fbfa]
  - @osdlc/config-layers@0.12.0

## 0.8.6

### Patch Changes

- 93bba46: `getPr` on the GitHub host works again with gh older than v2.63.0: its field list comes from typed-gh's `PR_VIEW_FIELDS`, which no longer asks for `baseRefOid`.
- Updated dependencies [93bba46]
- Updated dependencies [ebdb5ad]
  - @osdlc/typed-gh@0.20.0
  - @osdlc/typed-git@0.22.0

## 0.8.5

### Patch Changes

- Updated dependencies [3f84b08]
  - @osdlc/typed-git@0.21.0
  - @osdlc/typed-gh@0.19.2

## 0.8.4

### Patch Changes

- Updated dependencies [1ba6088]
  - @osdlc/typed-git@0.20.0
  - @osdlc/typed-gh@0.19.1

## 0.8.3

### Patch Changes

- Updated dependencies [6d37030]
- Updated dependencies [0297b95]
- Updated dependencies [2ee6d62]
- Updated dependencies [f8b19a9]
- Updated dependencies [976bbee]
- Updated dependencies [2fd3d61]
- Updated dependencies [c8470d6]
- Updated dependencies [0ce8abc]
- Updated dependencies [9c0f5ae]
  - @osdlc/command-seam@0.15.1
  - @osdlc/config-layers@0.11.0
  - @osdlc/typed-gh@0.19.0
  - @osdlc/typed-git@0.19.0

## 0.8.2

### Patch Changes

- Updated dependencies [b0ff1b3]
- Updated dependencies [cb56f16]
  - @osdlc/typed-git@0.18.0
  - @osdlc/typed-gh@0.18.2

## 0.8.1

### Patch Changes

- Updated dependencies [6236a97]
  - @osdlc/typed-git@0.17.0
  - @osdlc/typed-gh@0.18.1

## 0.8.0

### Minor Changes

- 621069f: `GithubCodeHost.getPr` reads a pull request's comments, reviews and inline review comments through `@osdlc/typed-gh`'s `prActivity`, in one GraphQL call, instead of `gh pr view`'s comments and reviews plus a REST call for the inline comments. Entry ids and thread ids are unchanged. Comments and reviews now carry `editedAt`, and activity is in timeline order. An activity read that fails, or cannot be read whole, now fails `getPr` instead of leaving the inline comments out.
  
  Breaking: `codeHostPrFrom(pr, activity)` takes the rows of `prActivity` as its second argument, in place of the inline comments already mapped to `Activity`.

### Patch Changes

- Updated dependencies [621069f]
- Updated dependencies [cde222c]
  - @osdlc/typed-gh@0.18.0
  - @osdlc/typed-git@0.16.0

## 0.7.12

### Patch Changes

- Updated dependencies [912296d]
  - @osdlc/typed-git@0.15.0
  - @osdlc/typed-gh@0.17.2

## 0.7.11

### Patch Changes

- Updated dependencies [e1a5941]
- Updated dependencies [cb8eafc]
  - @osdlc/command-seam@0.15.0
  - @osdlc/typed-git@0.14.0
  - @osdlc/typed-gh@0.17.1

## 0.7.10

### Patch Changes

- Updated dependencies [65605cb]
  - @osdlc/config-layers@0.10.0

## 0.7.9

### Patch Changes

- Updated dependencies [a148598]
- Updated dependencies [61b12ce]
  - @osdlc/config-layers@0.9.0
  - @osdlc/typed-gh@0.17.0

## 0.7.8

### Patch Changes

- Updated dependencies [25ccd9e]
  - @osdlc/typed-git@0.13.0
  - @osdlc/typed-gh@0.16.1

## 0.7.7

### Patch Changes

- Updated dependencies [51efdb6]
  - @osdlc/typed-gh@0.16.0

## 0.7.6

### Patch Changes

- Updated dependencies [4f764b7]
  - @osdlc/typed-gh@0.15.0

## 0.7.5

### Patch Changes

- 79407f5: Depend on `zod` `^4.6.6` instead of exactly `4.4.3`. 4.4.3 is covered by GHSA-mrhx-c7xc-m3w5 (memory exhaustion validating an oversized constrained collection; fixed in 4.6.6), and the exact pin made a consumer that already had a fixed `zod` install a second, vulnerable copy.

## 0.7.4

### Patch Changes

- Updated dependencies [e0aaba5]
  - @osdlc/typed-git@0.12.0
  - @osdlc/typed-gh@0.14.1

## 0.7.3

### Patch Changes

- b7fdc01: GitHub `updateComment` now tells a deleted comment from other failures through typed-gh's `classifyGhFailure`, instead of its own `(HTTP 404)` match on stderr. A 404 still throws `CommentNotFoundError`. Every other failure throws a `FailureError` carrying typed-gh's kind, such as `rate-limited` or `not-authenticated`.

## 0.7.2

### Patch Changes

- Updated dependencies [c58f58b]
  - @osdlc/typed-gh@0.14.0

## 0.7.1

### Patch Changes

- 5598ee8: A bot pull request's `author.login` from the GitHub host (`listPrs`, `listPrDetails`, `getPr`) is now the bare login (`osdlc-release`), not gh's `app/osdlc-release`. It now matches the REST activity authors and the Forgejo host. This comes from `@osdlc/typed-gh`'s login normalization.
- Updated dependencies [5598ee8]
- Updated dependencies [50a340a]
- Updated dependencies [65740a9]
  - @osdlc/typed-gh@0.13.0

## 0.7.0

### Minor Changes

- 7fe7f51: Breaking: `PrRef` has a required `host`, the lower-cased host its URL names. `parsePrInput` and both adapters' `parsePrUrl` fill it, so a GitHub Enterprise PR URL keeps its host and a caller can refuse a PR on a host it did not expect. Code that builds a `PrRef` by hand must add `host`.

### Patch Changes

- Updated dependencies [7fe7f51]
  - @osdlc/typed-git@0.11.1

## 0.6.2

### Patch Changes

- Updated dependencies [82d9841]
- Updated dependencies [ebe0e0d]
  - @osdlc/typed-git@0.11.0
  - @osdlc/typed-gh@0.12.1

## 0.6.1

### Patch Changes

- Updated dependencies [a4ca07d]
  - @osdlc/typed-gh@0.12.0

## 0.6.0

### Minor Changes

- da5e6a3: Behaviour change: the GitHub auth checks' `remote` check now accepts the same hosts host selection does: `github.com` or a subdomain of it (`ssh.github.com`), in any case. Before, only exactly `github.com` passed, so an `ssh://git@ssh.github.com:443/...` origin was routed to GitHub but failed its own check. A GitHub Enterprise host, a lookalike such as `notgithub.com` and a URL that only mentions `github.com` in its path still fail.
  Behaviour change (stricter): `parsePrInput` reads `owner/repo#N` through `@osdlc/typed-gh`'s `parsePrRef`, so the slug is held to typed-gh's rule. An owner that starts with `_`, `.` or `-` is now refused (null) where it used to be accepted.

### Patch Changes

- Updated dependencies [da5e6a3]
- Updated dependencies [da5e6a3]
- Updated dependencies [da5e6a3]
  - @osdlc/command-seam@0.14.0
  - @osdlc/typed-gh@0.11.0
  - @osdlc/typed-git@0.10.0

## 0.5.0

### Minor Changes

- b835ae4: Behaviour change: a Forgejo PR whose head repository is unknown is now reported `isCrossRepository: true` by `listPrDetails`, as `getPr` already read it as a fork. A caller never takes such a PR's branch for a branch of this repository.
  GitHub is detected from the remote's parsed hostname (`github.com` or a subdomain), so a URL that only mentions `github.com` in its path, or a host such as `notgithub.com`, is taken as Forgejo. The Forgejo PR listing now reads every page, with the author filter applied before the limit, and keeps paging when the server's `MAX_RESPONSE_ITEMS` is below the page size asked for. GitHub's `listComments` and the review comments `getPr` reads now cover every page; both use `gh api --paginate --slurp`, which needs gh 2.48 or later. A CR or LF in the Forgejo token is dropped, so it can no longer add a curl option.
  Behaviour change (stricter): the default Forgejo runner (`selectCodeHost` without `curl`) runs `curl` only from an absolute `PATH` entry. It runs in the repository and reads the token on stdin, so a `curl` the repository ships, found through a relative or empty `PATH` entry, no longer receives the token; with no `curl` on an absolute entry the run fails as `curl` not found.

### Patch Changes

- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [b835ae4]
- Updated dependencies [fdef74f]
  - @osdlc/command-seam@0.13.0
  - @osdlc/config-layers@0.8.0
  - @osdlc/typed-gh@0.10.0
  - @osdlc/typed-git@0.9.0

## 0.4.6

### Patch Changes

- Updated dependencies [9616994]
- Updated dependencies [d243a32]
- Updated dependencies [d243a32]
- Updated dependencies [9616994]
  - @osdlc/command-seam@0.12.0
  - @osdlc/typed-gh@0.9.5
  - @osdlc/typed-git@0.8.1
  - @osdlc/config-layers@0.7.3

## 0.4.5

### Patch Changes

- Updated dependencies [1a44195]
  - @osdlc/typed-git@0.8.0
  - @osdlc/typed-gh@0.9.4

## 0.4.4

### Patch Changes

- Updated dependencies [0cf31de]
  - @osdlc/command-seam@0.11.0
  - @osdlc/typed-gh@0.9.3
  - @osdlc/typed-git@0.7.2

## 0.4.3

### Patch Changes

- Updated dependencies [910deca]
- Updated dependencies [910deca]
  - @osdlc/command-seam@0.10.0
  - @osdlc/config-layers@0.7.1
  - @osdlc/typed-gh@0.9.2
  - @osdlc/typed-git@0.7.1

## 0.4.2

### Patch Changes

- Updated dependencies [007d8ee]
- Updated dependencies [cc2abe4]
- Updated dependencies [72f5049]
- Updated dependencies [b5aac07]
- Updated dependencies [41ef520]
  - @osdlc/config-layers@0.7.0
  - @osdlc/typed-gh@0.9.0
  - @osdlc/typed-git@0.7.0

## 0.4.1

### Patch Changes

- Updated dependencies [ae400e5]
  - @osdlc/typed-gh@0.8.0

## 0.4.0

### Minor Changes

- d9b0f77: **Breaking:** the port's queries return a `Result<T, CodeHostFailure>` instead of `null` for a failure. `listPrs`, `listPrDetails`, `getPr`, `listComments`, `reviewThreads` and `prForBranch` now say why they failed, with a `kind` (`not-installed`, `not-authenticated`, `network`, `not-found`, `rate-limited`, `timeout`, `http`, `unreadable`, `unsupported`, ...), a `message`, a `hint` and the `host`, the same for GitHub and Forgejo. `getPr` of a missing PR and `prForBranch` of a branch with no PR are still a success with `null`. `listPrs`, `getPr`, `selectCodeHost` and the others now return a `Result`, so a caller must read `.ok` and `.value` or `.error` instead of testing for `null`. `selectCodeHost` returns a `Result` and reports `no-remote`, `bad-remote` and `missing-token` as failures instead of throwing. Mutations still throw, now a `FailureError` carrying the same classified failure, so a signed-out `gh` during a write reads as `not-authenticated`. Forgejo's `getPr` fails when its comments, reviews or status call fails, where it read the failure as an empty list or as a PR with no checks. New exports: `CodeHostFailure`, `CodeHostFailureKind`, `missingToolFailure` (the `not-installed` failure for a host's tool, worded as the adapters word it) and `badRemoteFailure`. `@osdlc/result` is a new dependency.

### Patch Changes

- fb712e0: Ship the compiled `dist/` only. The `bun` export condition and the TypeScript source are no longer in the package, so Bun, Node and every bundler load the same compiled ESM and `.d.ts` files. Bun still works through the compiled `dist/`.
- fb712e0: Make every package follow the same conventions. The published manifests and READMEs change; the runtime code and the `dist/` files do not.
  
  - `author` is `sksizer` in every manifest (`@osdlc/typed-gh` had none).
  - `engines.node` is no wider than any dependency's. `@osdlc/typed-gh` and `@osdlc/code-host` now declare `^22.22.2 || ^24.15.0 || >=26.0.0`, the range of `@osdlc/typed-git` and its dependency `hosted-git-info`. `@osdlc/cli-tool` and `@osdlc/trust-repo` declare `>=22`, not `>=22.18`: a `dist/` install needs no TypeScript stripping.
  - `@osdlc/tsconfig` and `@osdlc/prettier-config` are ESM with `sideEffects: false`, and ship SECURITY.md and CONTRIBUTING.md. `@osdlc/prettier-config` has an `exports` map (`.` is `index.json`) in place of `main`.
  - Every README has `## Install` and `## Licence` sections, and every CHANGELOG starts `# @osdlc/<name>`.
  - `@osdlc/color` and `@osdlc/markdown-contract` no longer set a coverage threshold.
  - `@osdlc/yaml-splice` reaches its WebAssembly glue through a `#wasm` entry in `imports`. The shipped `dist/` files are the same.
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [fb712e0]
- Updated dependencies [fb712e0]
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
- Updated dependencies [d9b0f77]
  - @osdlc/command-seam@0.9.0
  - @osdlc/typed-gh@0.7.0
  - @osdlc/typed-git@0.6.0
  - @osdlc/config-layers@0.6.1
  - @osdlc/result@0.1.0

## 0.3.1

### Patch Changes

- 41f1d6b: First public release. `@osdlc/code-host` is the `CodeHost` port for pull requests: what a code host answers about a pull request, with an adapter for each host. It moves here from the development repository, where it was `@sksizer/code-host`.
  
  - `CodeHost`: the port for pull requests, with GitHub and Forgejo adapters. Every shell-out goes through an injected command runner, so tests need no network and no login.
  - The GitHub adapter works through the `gh` CLI and `@osdlc/typed-gh`.
  - The Forgejo adapter uses `curl` and the REST API. It reads its token from `FORGEJO_TOKEN` by default; the `forgejoTokenEnv` option names another variable.
  - `selectCodeHost`: picks the adapter from the git remote.
  - Auth checks for both hosts, for a doctor command to run.
  - `PrFacts` and `assemblePrFacts`: the facts about a pull request, gathered through the port.
  - A `code_host` config section, read through `@osdlc/config-layers`.
  - PR-reference parsing.
  - Depends on `@osdlc/command-seam`, `@osdlc/config-layers`, `@osdlc/typed-gh`, `@osdlc/typed-git` and `zod`. ESM with `.d.ts` types, for Node 22.18 or newer; Bun also runs it. Licence `MIT OR Apache-2.0`.
