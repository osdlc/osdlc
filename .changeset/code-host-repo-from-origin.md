---
'@osdlc/code-host': minor
---

Fixed: on GitHub, `selectCodeHost` acts on the repository `origin` names. In a clone that also has a remote named `upstream`, gh picked that one, so `createPr` and `prForBranch` could go to the upstream repository. In a fork's clone every call now goes to the fork, even where `gh repo set-default` names the upstream; to act on the upstream, pass `remote: 'upstream'`. With the `github` override and an `origin` that is not on GitHub, gh no longer looks for a remote that is: name it with `remote`.

Changed: before a listing by `author` and the comment calls, `GithubCodeHost` looks its repository up once, so a remote that still has the name from before a rename works. A listing by `author` of a repository GitHub does not show is a `not-found` failure.

Added: `GithubCodeHost` takes `repo` (`owner/name`) and `hostname`, and then never asks gh which repository the clone is. `selectCodeHost` takes `remote`, the remote whose repository the GitHub adapter acts on (default `origin`; another one that is missing or unreadable is a failure), and `resolveAlias`, which looks up the host behind an SSH config alias in it.
