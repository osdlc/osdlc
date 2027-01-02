# @osdlc/package-history

## [0.1.0] - 2026-12-28

First release. Moved out of the sdlc CLI, where it is behind `sdlc lib history`.

- `packageHistory` lists the commits that shaped a package across its moves, grouped into the merges
  that landed them, with a hint of which touched the public API.
- `defaultBranchRef` finds the default branch.
- `prFromSubject` reads the pull request number from a merge or squash subject.
