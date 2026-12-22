# Ship compiled output, not source

## Decision

The package ships compiled JavaScript, declarations and one stylesheet in `dist/`. It does not ship `.ts` and `.vue` source.

## Why

Node does not load `.ts` or `.vue` files from `node_modules`. A consumer without a bundler that compiles them cannot use a package that ships source. The package is a plain Vue library, so it follows `@osdlc/panes-vue`:

- `vite build` writes `dist/index.js` and `dist/style.css`.
- `vue-tsc` writes the declarations.
- `scripts/declarations.mjs` rewrites their relative specifiers so that Node resolves them.

`vue` and `@tanstack/vue-virtual` stay external. The consumer installs them.

## Consequences

- The consumer imports `@osdlc/node-tree-vue/style.css` once.
- A test over the built `dist/` (`tests/smoke.mjs`) imports the package by name, as a consumer does.
