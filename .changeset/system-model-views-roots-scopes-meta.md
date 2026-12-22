---
"@osdlc/system-model-views": patch
---

Fixed: the view models, the treemap and the read API, with corrections to the README, SECURITY.md and TSDoc.

- `codeTree`, `moduleTree` and `levelView().modules` draw the members of a workspace whose root is itself a package. They used to draw only the root package's own modules at the repo, and nothing for a directory such as `packages`. A level of a single-repo model that names no `repo` gets its code too.
- `levelView` finds the packages of a single-repo model when the level names the repo, does not add a nested repo's lines to the repo around it a second time, and counts a task or a capability that two packages share once.
- `packageView` returns `undefined` for an id that is not a package, as documented. `usedByElsewhere` lists packages of other repos only: it used to list users in the same repo when the nodes carry no `repo` prop, and libraries. What a package imports from and calls in itself is left out, so its own name is no longer reported as undeclared. A task that the query does not hold is a row with an `unknown` task instead of an error.
- `librariesView`, `packagesIndex` and `neighbourhoodGraph` count a dependency declared in two scopes, such as peer and dev, once.
- `crossRepoView` counts the dependencies of packages only, and in a link counts one declared in two scopes once. A library that depends on a published identity used to add a link from a repo called `undefined`. It finds the repo of a package with no `repo` prop through its parents.
- `neighbourhoodGraph` no longer returns edges to a library identity that it left out, which happened when `out` had no `alias_of` or the limit folded it. It follows the identity's users only when `in` has `depends_on`.
- `sumLoc` keeps `byRole` in the order of the file groups.
- `layoutTreemap` leaves out cells with no logic lines, which could get a `NaN` size, folds the smallest cells whatever order they come in, and marks a directory as folded when `pad` leaves its children no room.
- `createModelHandler` and `createShardQuery` no longer keep `meta.json`, so `toolsView` and `levelView` over the read API report the runners that were skipped after the first read. `createDetailsClient().level` and `loadView` return `undefined`, not `null`, for an empty answer.
