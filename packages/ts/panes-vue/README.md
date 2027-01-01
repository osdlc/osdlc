# @osdlc/panes-vue

A Vue 3 **pane-layout primitive**: N configurable regions in a flex row or column with
drag-resize, collapse to an indicator strip, hidden panes and viewport clamping.

Use it when an application shell needs side panels, a main area and a bottom panel that the user can
resize and fold away, and you want the layout engine without a design system attached. It knows about
regions, sizes, dividers and collapse, and nothing else:

- **no app semantics**: regions are opaque string ids,
- **no keyboard ownership**: it exposes imperative methods (`toggle`, `resize`, `focus`) for your own
  keyboard or focus registry to drive,
- **no design-system coupling**: it is plain Vue 3, themed only through a `--pane-*` CSS variable
  contract with built-in fallbacks.

Do not use it for a single splitter between two fixed areas that never collapse (a plain CSS
`resize` or a small splitter library is lighter), or for accessible splitter widgets with full
ARIA value semantics (see Alternatives).

## Install

```sh
npm install @osdlc/panes-vue vue
```

Vue 3.5.2 or later is a peer dependency. The package is ESM only and ships compiled JavaScript with
declarations. It supports evergreen browsers. The test helper
`@osdlc/panes-vue/testing/headlessRenderer` also runs under Node 22 or later.

Import the component styles once, and either the default tokens or your own mapping:

```ts
import '@osdlc/panes-vue/style.css'
import '@osdlc/panes-vue/tokens.css' // or map --pane-* onto your own tokens
```

## Usage

```vue
<script setup lang="ts">
import { PaneGroup, type PaneConfig } from '@osdlc/panes-vue'
import '@osdlc/panes-vue/style.css'
import '@osdlc/panes-vue/tokens.css' // or map --pane-* onto your own tokens

const panes: PaneConfig[] = [
  { id: 'rail', mode: 'fixed', width: 200, collapsible: true, title: 'Experiences' },
  { id: 'secondary', mode: 'resizable', width: 320, minWidth: 200, collapsible: true },
  { id: 'main', mode: 'flex', minWidth: 320 },
  { id: 'aux', mode: 'resizable', width: 300, minWidth: 200, collapsible: true, side: 'end' },
]
</script>

<template>
  <PaneGroup :panes="panes" @focus="onFocus">
    <template #rail>…</template>
    <template #secondary>…</template>
    <template #main>…</template>
    <template #aux>…</template>
  </PaneGroup>
</template>
```

Fill each region through a **named slot matching its id**. `PaneGroup` exposes
the controller via `defineExpose({ controller })`, so your keyboard registry
can call `controller.toggle('secondary')` etc.

### Axis

`axis` picks the direction a group lays out along: `'row'` (the default, panes
side by side with vertical dividers) or `'column'` (panes stacked, separated by
horizontal dividers).

```vue
<PaneGroup axis="column" :panes="[
  { id: 'main', mode: 'flex', minWidth: 160 },
  { id: 'panel', mode: 'resizable', width: 220, minWidth: 80, collapsible: true, side: 'end' },
]">
  <template #main>…</template>
  <template #panel>…</template>
</PaneGroup>
```

Everything that says *width* in this package (`width`, `minWidth`, `railWidth`, `collapsedWidth`,
indicator `width`/`peekWidth`, `controller.containerWidth`, `state[id].width`) is a length
**along the group's axis**: pixels of width in a row, pixels of height in a column. The names are
the row names, kept so row callers stay as they are. In a column, `side: 'end'` means docked at the
bottom, so the collapse chevron (unless the pane is headerless), the hairline and the peek overlay
face the other way.

The horizontal divider drags like the vertical one. In a column group it is
also a focusable `separator`:

- ArrowUp and ArrowDown move it 16px (Shift: 64px). It stops at the minimum size of the neighbour.
- The divider leaves arrow keys with Ctrl, Meta or Alt held for the app.
- There is no Home/End or Enter-to-collapse, and no `aria-valuenow`, because a flex pane has no
  tracked size to report.

This is the divider's own focus-local handling, not a global key registry. Row dividers remain
pointer-only.

Groups nest freely. Each group clamps against its own container along its own
axis: a column group works as the `main` region of a row group. The group reads `axis` once when it
is created, like `panes`. The controller exposes it as `controller.axis`. The package persists
nothing, so a host that saves sizes keys them by the group's axis and pane ids itself.

### Keeping a hidden pane mounted

`controller.hide(id)` withholds a pane: no DOM, no size, no divider. Its content
unmounts, so anything stateful in it starts over on `show(id)`. To keep the DOM instead, set
`keepMounted: true` on the pane's config. A hidden `keepMounted` pane gets `display: none` (and
`data-pane-hidden`). This also drops it from the accessibility tree and the tab order. It still
claims no size and has no divider beside it.

Zero-size hazard: a hidden kept pane is `display: none`, so a `ResizeObserver` inside it fires with
0×0 and again with the real size on show. Content that fits itself on every callback (xterm's
`FitAddon`, CodeMirror) must ignore zero-size entries.

Default off. A shell sets it on its main region so that maximizing a panel does not remount the
stage.

```ts
{ id: 'content', mode: 'flex', keepMounted: true }
```

### Headerless panes

`header: false` removes a collapsible pane's title/chevron header strip. The
pane keeps everything else: collapse state, resizing, the collapsed indicator
(and its expand affordance), the `collapsed` slot and divider keyboard handling.
The host draws its own header inside the content and collapses through the
controller (`toggle` / `collapse` / `expand`). The pane's `title` is still the
label of the collapsed indicator and its expand button. Default `true`.

```ts
{ id: 'panel', mode: 'resizable', collapsible: true, header: false, title: 'Panel' }
```

### Pane modes

| mode        | size behaviour (along the axis)                                   |
| ----------- | ----------------------------------------------------------------- |
| `fixed`     | always `width` (200px if omitted); not resizable                  |
| `resizable` | drag-resizable; starts at `width`, floored at `minWidth`          |
| `flex`      | fills remaining space; `minWidth` enforced                        |

`minWidth` is 120px if omitted. A `resizable` pane without a `width` starts at its `minWidth`, or at
240px with neither set.

Any pane with `collapsible: true` gets a collapse chevron unless it sets
`header: false`. Collapsing animates
the pane's size along the axis on the `--pane-motion-panel` curve while its children stay
laid out at full width (min-width + clip) and cross-fade — they slide out of
view rather than reflowing through every intermediate width. A `flex` pane is the
exception. It has no tracked size, so its children are held at its configured `width`
instead, never below its `minWidth`. Without a `width` that is `minWidth`, or 240px with
neither set. Only its minimum size slides: it closes from there, and opens to its full
size at once.

### Collapsed indicators

A collapsed pane leaves a narrow, clickable strip behind. Which strip is a
**registry**, not an enum, so an app can add its own:

| id      | size* | shows                                              |
| ------- | ----- | -------------------------------------------------- |
| `spine` | 13px  | icon + hover grip (the default)                    |
| `tab`   | 21px  | rotated label                                      |
| `peek`  | 8px   | hot edge — hover overlays the pane, click docks it  |
| `rail`  | 44px  | icon + rotated label (honours `railWidth`)         |

Peek is the one with behaviour. When the user hovers the 8px edge, the pane floats *absolutely* over
its neighbour, so the group's geometry never moves. A click docks it.

\* Size along the group's axis: width in a row, height in a column. In a column
the strip is a horizontal bar and the label is not rotated. An app-registered
style gets no column-specific CSS from this package beyond what the built-ins
use; give it a `className` and style it for both axes yourself.

```vue
<PaneGroup
  :panes="panes"
  :indicators="[{ id: 'bar', label: 'Bar', width: 30, icon: true, showLabel: true }]"
  indicator-default="spine"
  :indicator-preference="myPersistedPreference"
  @indicator-change="save"
/>
```

Right-clicking an indicator opens a per-pane override menu. Set
`indicator-menu="none"` and listen for `@indicator-menu` to render your own.

**Precedence**, most specific first:

```text
per-pane user override → user setting → PaneConfig.indicator →
indicatorDefault → package default
```

So a per-pane override survives a later change to the global default. The user
half is the `{ default, overrides }` object you can persist and hand back:

```ts
interface PaneIndicatorPreference {
  default: string | null
  overrides: Record<string /* paneId */, string /* styleId */>
}
```

Pass one via `indicator-preference` to own persistence; omit it and the group
keeps its own. An override naming a style that is no longer registered falls
through to the next layer rather than breaking.

A plain object works — a parsed `localStorage` blob handed straight in stays
reactive, because the group wraps it. It writes through, so the object you
persist is the object that gets updated, but the group reads it through that
wrapper: `controller.indicatorPreference` is the wrapper, not your object, and
a write you make *directly* on your own copy is not observed. Change it through
the controller (`setIndicatorDefault` / `setIndicatorOverride` /
`clearIndicatorOverride` — what the built-in menu calls), or hand over a
`createPaneIndicatorPreference()` object, which is reactive to begin with.

Indicators sit at `--pane-indicator-z` (70), above an app's edge-resize strips —
an 8–21px strip loses every hover fight otherwise.

### Custom collapsed content

A pane can collapse to arbitrary app content instead of an indicator, through
the `#<paneId>-collapsed` slot. This is how a *functional* mini-rail is built —
tiles that still do something while the pane is folded — without this package
learning anything about the app's domain:

```vue
<PaneGroup :panes="panes">
  <template #sources>…full content…</template>
  <template #sources-collapsed="{ expand, controller }">
    <MyMiniRail @open="expand()" />
  </template>
</PaneGroup>
```

Give that pane a `collapsedWidth` — the app owns what the strip contains, so it
owns how wide it must be. Clicking the slot only focuses the pane, so the
package draws its own expand button (`data-pane-expand`) beside it.

### Drawers in a narrow container

Set the `drawers` prop when the container has no room for the side panes beside the page:

```vue
<PaneGroup :panes="panes" :drawers="windowIsNarrow" />
```

Every collapsible pane is then drawn folded, as its indicator strip or its `collapsed` slot. A click
or tap on the strip lays the pane over its neighbours as a drawer, and the page behind it is dimmed.
One drawer is open at a time. It closes on a tap outside, on Escape, on its own chevron, and when
the host calls `controller.setPeeking(null)`, e.g. after a navigation. A tap in a menu or dialog
teleported to `<body>` does not close it, and Escape does not when something inside has called
`preventDefault()`. Hovering a `peek` strip opens nothing in this mode.

The prop is live, and the mode changes nothing that a host saves. `state[id].collapsed` and the
widths stay as the user left them, so the layout is back when the prop goes false. Read
`controller.isFolded(id)` for how a pane is drawn. `controller.toggle(id)` opens and closes the
drawer, while `collapse(id)` and `expand(id)` still set the user's own state. A pane that is alone
in the group, because the host hid the rest to maximize it, is not folded.

A drawer is as wide as the pane, less where the container is too small for that, so 44px of the page
always stays free. `--pane-scrim` is the colour of the dimming and `--pane-scrim-z` (69) its layer.

### Theming

Set the `--pane-*` variables anywhere above the group. Importing
`@osdlc/panes-vue/tokens.css` gives a neutral light/dark default. To ride an
existing design system, map instead:

```css
:root {
  --pane-border: var(--app-border);
  --pane-surface: var(--app-bg-surface);
  --pane-accent: var(--app-accent);
  --pane-motion-panel: var(--app-motion-panel);
}
```

If your application has its own design tokens, this mapping is the usual path: set the `--pane-*`
variables from your tokens in your layout and skip `tokens.css`, so dark mode arrives through your
tokens. The `prefers-color-scheme` media query in `tokens.css` only governs the standalone fallback.

Motion is part of the contract, not hardcoded: `--pane-motion-panel` (the
collapse curve), `--pane-motion-fast`, `--pane-motion-label`,
`--pane-motion-fade` and `--pane-motion-fade-out`. The defaults are the design
values, so the package still animates correctly with no design system present.
If a host re-points `--pane-motion-panel` to a different *duration*, pass a
matching `animate-duration` — that prop is the JS-side window during which the
width transition stays armed.

Column groups use two extra peek shadows, `--pane-peek-shadow-column` (pane
at the top, shadow falling down) and `--pane-peek-shadow-column-end` (pane at
the bottom, shadow falling up). Both default to the same soft black as the row
shadows in light mode; the dark-mode row shadows are darker (`tokens.css`)
and the column shadows have no dark-mode values.

Corner radius is part of the contract too: `--pane-radius` (default `0`) sets
the pane surface's `border-radius`, and the focus ring overlay inherits it so
the two stay in sync. A host bridges it from its own radius scale to opt
panes into rounded corners; unset, panes keep square corners.

`prefers-reduced-motion: reduce` disables the collapse slide and the pane,
indicator and focus-ring fades. The `collapsed`-slot expand button's fade and
the divider line's hover transition are not covered.

### Touch

On a touch screen (`@media (pointer: coarse)`) the collapse button and the rows of the indicator menu are 44 px high, and so is the expand button above a `collapsed` slot: `--pane-expand-size` is 44 px there. The indicator strips keep their width.

## Stability

The package is 0.x, so any minor release may break the API. Within that, each export is stable or
experimental. A breaking change to a stable export is listed in the CHANGELOG under "Breaking". Any
release may change or remove an experimental export.

The experimental exports of `@osdlc/panes-vue`:

`providePaneGroup`, `usePaneGroup`, `PaneGroupKey`, `DEFAULT_FIXED_WIDTH`,
`createPaneIndicatorRegistry`, `BUILT_IN_PANE_INDICATORS`, `DEFAULT_PANE_INDICATOR`,
`SPINE_INDICATOR`, `TAB_INDICATOR`, `PEEK_INDICATOR`, `RAIL_INDICATOR`, `PaneIndicatorDefinition`,
`PaneIndicatorMenuRequest`, `PaneIndicatorRegistry`

The experimental exports of `@osdlc/panes-vue/testing/headlessRenderer`:

`mountHeadless`, `waitFor`, `StubNode`

A test compares these lists with the `@experimental` tags in the source. The stable surface is
`PaneGroup`, `createPaneGroup`, `createPaneIndicatorPreference` and the types of the controller and
its configuration. The indicator registry is experimental because only custom collapsed-pane styles
need it.

## Testing in your application

`@osdlc/panes-vue/testing/headlessRenderer` mounts a component into a plain-object tree, so a suite can
mount a `PaneGroup` and assert on emitted events and structure without a DOM. `PaneGroup` measures
itself with a `ResizeObserver`, so define a stub of that global first, as `examples/` does:

```ts
import { mountHeadless, waitFor } from '@osdlc/panes-vue/testing/headlessRenderer'
```

Runnable examples are in [`examples/`](./examples/); the test suite runs them.

## Alternatives

Checked on 2026-12-19.

- [`reka-ui`](https://reka-ui.com) Splitter (`SplitterGroup`, `SplitterPanel`, MIT, 2.12.0): resizable
  and collapsible panels, minimum sizes, keyboard support and pixel sizes through `sizeUnit`. It has no
  collapsed-indicator registry, no `keepMounted` across hide and show, no group-level reactive
  controller, no clamping against the container and no headless renderer. Choose it if you already use
  reka-ui and only need resizing with accessible splitter semantics.
- [`splitpanes`](https://github.com/antoniandre/splitpanes) (MIT, 4.1.2): resize, nesting and
  keyboard steps, but no collapse to a strip.
- [`vue-resizable-panels`](https://www.npmjs.com/package/vue-resizable-panels) (MIT, 0.0.1, 2023) and
  `vue-panes` (MIT, 0.0.0, 2023): early ports with no release since.
- [`paneforge`](https://paneforge.com) (MIT): the equivalent for Svelte, not Vue.

The reasoning is in [`decisions/`](./decisions/).

## Development

The repository is a pnpm workspace. See [CONTRIBUTING.md](./CONTRIBUTING.md).

```sh
pnpm install
pnpm --filter @osdlc/panes-vue run build
pnpm --filter @osdlc/panes-vue test
```

## Licence

`MIT OR Apache-2.0`, at your option. See [LICENSE-MIT](./LICENSE-MIT) and
[LICENSE-APACHE](./LICENSE-APACHE).
