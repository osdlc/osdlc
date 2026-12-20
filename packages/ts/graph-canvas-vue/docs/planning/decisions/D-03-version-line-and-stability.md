---
id: D-03
type: decision
state: accepted
created: 2026-12-19
---

# D-03: Version line and stability

## Decision

- The first version is 0.3.0, set in `package.json` by hand. The owner confirmed it on 2026-12-19.
- Before the first release the package had versions 0.1.0 to 0.3.0 that were never published. The
  CHANGELOG keeps them as history, rebuilt from the git log.
- The package stays 0.x. Any minor release may break the API, and a breaking change to a stable
  export is listed under "Breaking" in the CHANGELOG.
- `GraphCanvasNode`, `GraphCanvasEdge` and `link` are experimental; a test checks the README list
  against the `@experimental` tags.

## Why

- 0.3.0 matches the version the apps that use the package already carry. It is not 1.0 because the
  API has had no outside users and its examples are new.
