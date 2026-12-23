# Name, licence and supported platforms

## Decision

- The package is `@osdlc/markdown-ui`.
- The licence is `MIT OR Apache-2.0`, as for every library in this repository.
- It supports the Nuxt 4 and Nuxt UI 4 versions named in `peerDependencies`. The tests run under Node 22 or later, and the UI targets current browsers.

## Why

On 2026-12-20 the npm name `@osdlc/markdown-ui` held only placeholder versions. The unscoped `markdown-ui` on npm is an unrelated package from 2017. The packages `@markdown-ui/*` and `@c2-markdown-ui/*` are a different product: UI components that live inside Markdown. This package is the other direction: a Markdown surface inside a Vue app. The scope `@osdlc` is the home of its engines, `@osdlc/markdown-editor` and `@osdlc/markdown-render`.

## Consequences

- The first published version is 0.6.0. In 0.x, a minor release may break an export. Each such break is listed in the CHANGELOG.
- The README says what the package is not, so a reader who wants embedded components finds the right package.
