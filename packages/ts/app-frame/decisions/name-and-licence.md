# Name, licence and supported platforms

## Decision

- The package is `@osdlc/app-frame`.
- The licence is `MIT OR Apache-2.0`, as for every library in this repository.
- It supports the Nuxt 4 and Nuxt UI 4 versions named in `peerDependencies`. It targets current browsers and Tauri 2. The five `@tauri-apps/*` packages are optional peers. The tests run under Node 22 or later.

## Why

On 2026-12-20 the npm name `@osdlc/app-frame` held only placeholder versions. The unscoped `app-frame` on npm is an unrelated package. The scope `@osdlc` is the home of its parts: `@osdlc/ui`, `@osdlc/panes-vue` and `@osdlc/node-tree-vue`.

## Consequences

- The first published version is 0.12.0, the number the history already reached. In 0.x, a minor release may break an export. The CHANGELOG lists each break.
