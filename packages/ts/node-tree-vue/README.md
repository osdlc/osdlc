# @osdlc/node-tree-vue

A Vue 3 tree that opens one level at a time over a paged node source. Use it to browse data that is too big or too slow to load at once, such as a file tree, a note vault or a remote listing.

The model (`useNodeTree`) knows three things:

- Nodes have opaque addresses.
- A container may or may not have children.
- A page of children may not be all of them.

Everything else comes from a `NodeSource` that you supply. The transport is injected, so the package knows no host.

The package gives you:

- **A lazy model.** It fetches a branch when the user opens it, caches it, and shows a row when a page is cut short.
- **A multi-root scope.** One read is fanned out to several scope items. If one item fails, the others still show.
- **A pane.** `NodeTreePane` draws the rows with keyboard navigation and windowed rendering.

Do not use it for a small tree that you already hold in memory and never page. A plain tree view is lighter. See Alternatives.

## Install

```sh
npm install @osdlc/node-tree-vue vue
```

Vue 3.5.2 or later is a peer dependency. The package is ESM only. It ships compiled JavaScript and declarations. It supports evergreen browsers. The tests run under Node 22 or later.

Import the stylesheet once:

```ts
import '@osdlc/node-tree-vue/style.css'
```

## Quick start

```vue
<script setup lang="ts">
import {
  defineStaticSource,
  entriesFromPaths,
  NodeTreePane,
  useNodeTree,
  type ScopeTarget,
  type TreeRow,
} from '@osdlc/node-tree-vue'
import '@osdlc/node-tree-vue/style.css'

const source = defineStaticSource('files', entriesFromPaths(['docs/intro.md', 'docs/faq.md', 'README.md']))
const scope: ScopeTarget[] = [{ id: 'project' }]
const tree = useNodeTree(source, scope, { transport: null })

const toggle = (row: TreeRow) => void tree.toggle(row)
</script>

<template>
  <NodeTreePane :rows="tree.rows.value" label="Project files" @toggle="toggle" />
</template>
```

A static source holds its entries in memory. For a real source, call `defineNodeSource` with a `list` function. It returns one page of children for an address.

Runnable versions of every snippet are in [`examples/`](./examples/). The test suite runs them.

## Usage

### The model

`useNodeTree(source, scope, { transport })` returns the rows to draw and the calls that change them.

- It keeps a branch cache keyed by scope item and address.
- It fetches one level at a time.
- It invalidates the branches that a scope change affects.
- It reveals a node programmatically: `expandChain` opens the ancestors and reports what it opened, and `collapse` closes them again.
- It invalidates one branch or one item, and `refresh` keeps the expansion.

A truncated page produces a `more` row. The row shows how many nodes are on screen and, when the source knows it, how many there are.

### The pane

`NodeTreePane` draws the rows. It is controlled: rows and selection come in as props, and each gesture leaves as an event.

- It draws a section for each scope item, and child-count badges.
- It has roving-tabindex keyboard navigation. A key that a text field in a slot needs, or one pressed with Alt, Ctrl or Meta, is left alone.
- A `more` row whose page is loading has `aria-disabled`, not `disabled`, so it keeps keyboard focus.
- It supplies the `rowIcon`, `rowAttrs`, `sectionAttrs`, `row-label` and `row-meta` seams. `iconComponent` plugs in the icon system of a host.
- From `virtualizeAt` rows (200 by default), only the rows near the viewport mount. `rowBox` tells a host where a row sits in the scrolled list.
- When an arrow key, Home or End moves focus onto a node row, the pane emits `cursor(row)`. A host can make its selection follow the keyboard. A click emits only `activate`.
- `focusNode(scopeId, address)` scrolls a row into view and focuses it.

### Markers and reveal

- `useMarkerRollup(markers, { parentOf, fold, compare })` folds per-address markers into every ancestor. It loads no branch. `parentOf` is required because addresses are opaque. `compare` is the sibling order of the source. One roll-up covers one scope item.
- `NodeTreeMarker` draws a dot for the marker of a row and a ring with a count for the roll-up of a folder. Put it in the `row-meta` slot.
- `reveal(target, address, ancestors)` expands the ancestors, pages through any `more` row that hides the target, then calls `focusNode`. It stops at a page that fails. A later reveal on the same tree replaces an earlier one. The earlier one then focuses nothing.
- `nextMarked` and `previousMarked` step through the marked addresses of a roll-up, wrapping, and reveal the result.

### Static sources

`defineStaticSource(id, entries, { compare, flat })` makes a source over in-memory `{ address, parent, label, kind }` entries.

- It returns one page for each folder, and never truncates.
- Each folder sorts on its first list: containers first, then a cached `Intl.Collator`. Pass `compare` for another order, or `'input'` to keep the given order.
- `flat: true` lists every leaf at the top, in input order.
- A repeated address is dropped.
- It exposes `compare` and `parentOf`, which you can pass to `useMarkerRollup`, and `replace` to swap the entries.
- `entriesFromPaths` builds entries from `/`-separated paths. `parentOfPath` is the matching `parentOf`. These are the only places where the package splits a path. Absolute paths share one top folder, with an empty address and the label `/`.
- `entriesFromTree` builds entries from nested `{ key, label, children? }` nodes. Use it with `compare: 'input'` to keep the given order.
- `compareKindThenLabel` is the default sibling order. A host source can use it to list in the same order.

### Scoped reads

`useScopedRead` is the fan-out that the root level of the tree uses. It is exported so that you can get the same partial-failure behaviour elsewhere.

- Rows carry the scope item they came from, in scope order.
- A failing item does not blank the list. Its error goes in `failures`.
- A run that finishes after the scope changed writes nothing.
- An empty scope reads nothing.

`setFanOutPolicy` sets one policy for everything on the page that uses the same copy of the package. See Stability.

### Performance

The tests in `tests/budget.test.ts` check two budgets:

- The roll-up of 10,000 markers in a tree of 50,000 paths takes less than 20 ms.
- `entriesFromPaths` and the root listing of 50,000 paths take less than 50 ms.

The test allows three times each budget, for slow CI machines.

### Touch

On a touch screen (`@media (pointer: coarse)`) every row is at least 44 px high, and a long press selects no text and starts no drag. WebKit on an iPad sends no `contextmenu` event for a long press. `@osdlc/app-frame` sends one; without it, your app must.

### Theming

The components read `--ds-*` CSS variables. Each read has a built-in fallback, so the pane renders without a themed shell. To theme the pane, set the variables on an element above it. The variables are:

| Variable                   | Used for                                            |
| -------------------------- | --------------------------------------------------- |
| `--ds-accent`              | tint of the selected row, hover border of a more row|
| `--ds-bg-hover`            | row under the pointer                               |
| `--ds-bg-rail`             | pane background                                     |
| `--ds-border`              | toolbar and footer borders, border of a more row    |
| `--ds-focus-ring-color`    | keyboard focus outline colour                       |
| `--ds-focus-ring-width`    | keyboard focus outline width                        |
| `--ds-radius-xs`           | corner radius of a row and of a more row            |
| `--ds-row-current-bg`      | background of the selected row, replaces the accent tint|
| `--ds-status-error`        | `error` marker tone                                 |
| `--ds-status-info`         | `info` marker tone                                  |
| `--ds-status-success`      | `success` marker tone                               |
| `--ds-status-warning`      | `warning` marker tone                               |
| `--ds-status-warning-ink`  | text of an error row                                |
| `--ds-text-dim`            | disclosure buttons, counts, empty rows and the `neutral` marker tone|
| `--ds-text-label`          | section header text                                 |
| `--ds-text-muted`          | row glyphs, more row text, text of an empty list    |
| `--ds-text-primary`        | text of a hovered or selected row                   |
| `--ds-text-secondary`      | text of a row                                       |

Earlier versions read the same variables with the prefix `--d-`. If a design system in your project still sets the old names, rename them.

## Stability

The package is 0.x, so any minor release may break the API. Each export is stable or experimental. A breaking change to a stable export is listed in the CHANGELOG under "Breaking". Any release may change or remove an experimental export.

The stable exports are `useNodeTree`, `defineNodeSource` and `NodeTreePane`, with the types they use: `NodeAddress`, `NodeCount`, `NodeListContext`, `NodePage`, `NodeSource`, `TreeNode`, `TreeRow`, `TreeRowRole`, `UseNodeTree`, `UseNodeTreeOptions` and `ScopeTarget`.

The experimental exports of `@osdlc/node-tree-vue`:

`NodeTreeMarker`, `useMarkerRollup`, `MarkerRollup`, `MarkerRollupOptions`, `reveal`, `nextMarked`, `previousMarked`, `RevealPane`, `RevealTarget`, `defineStaticSource`, `entriesFromPaths`, `entriesFromTree`, `parentOfPath`, `compareKindThenLabel`, `StaticEntry`, `StaticSource`, `StaticSourceOptions`, `NestedNode`, `useScopedRead`, `defineScopedCommand`, `scopeSignature`, `resolveFanOutStrategy`, `setFanOutPolicy`, `FanOutPolicy`, `FanOutStrategy`, `ScopedCommand`, `ScopedReadAllContext`, `ScopedReadContext`, `ScopedReadFailure`, `ScopedReadResult`, `ScopedRow`, `UseScopedRead`, `UseScopedReadOptions`

A test compares this list with the `@experimental` tags in the source.

`setFanOutPolicy` changes module state. The policy applies to every `useScopedRead` and `useNodeTree` on the page that uses the same copy of the package, and a second call replaces the first. Set it once, at start-up.

## Alternatives

Checked on 2026-12-20.

- [`reka-ui`](https://reka-ui.com) `Tree` (MIT, 2.12.0), and Nuxt UI `UTree` (MIT, 4.13.3) which uses it. It is an accessible tree view with keyboard navigation. It has no lazy fetch for each level with cached branches, no truncation rows for paged lists, no multi-root fan-out with partial failure, and no marker roll-up. Choose it if you already hold the whole tree and only need the view.
- [`@ark-ui/vue`](https://ark-ui.com) `TreeView` (MIT, 5.40.3) and `@zag-js/tree-view` (MIT, 1.49.5). They are state-machine tree views with the same gaps.
- [`he-tree-vue`](https://www.npmjs.com/package/he-tree-vue) (MIT, 3.1.2) and [`vue3-tree-vue`](https://www.npmjs.com/package/vue3-tree-vue) (MIT, 2.0.16). They are drag-sort and basic trees. `he-tree-vue` had no release for more than 12 months.
- [`vue-virtual-tree`](https://www.npmjs.com/package/vue-virtual-tree) (ISC, 4.0.7). It has had no release since 2022.

The reasoning is in [`decisions/`](./decisions/).

## Development

The repository is a pnpm workspace. See [CONTRIBUTING.md](./CONTRIBUTING.md).

```sh
pnpm install
pnpm --filter @osdlc/node-tree-vue run build
pnpm --filter @osdlc/node-tree-vue test
```

The package has no Storybook harness. The tests render the pane in jsdom.

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and [LICENSE-APACHE](./LICENSE-APACHE).
