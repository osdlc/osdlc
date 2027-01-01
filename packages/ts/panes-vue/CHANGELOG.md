# @osdlc/panes-vue

## [Unreleased]

## [0.5.0] - 2026-12-31

### Added

- 1b9760a: the `drawers` prop of `PaneGroup`, for a container too narrow to seat every pane. While it is set, each collapsible pane is drawn folded and opens over the page on a tap. The drawer closes on a tap outside and on Escape. The user's own collapsed state and the widths do not change. The controller has `drawers`, `isFolded(id)` and `drawerWidthOf(id)`.

### Changed

- c9e2b72: on a touch screen the collapse button, the expand button above a `collapsed` slot and the rows of the indicator menu are 44 pixels, so a finger can hit them.

## [0.4.1] - 2026-12-23

### Changed

- b5f878f: Fixed:

  - In a host without a `box-sizing` reset, a divider took 9px and each pane 1px more than the group reserves for them, so a full group ran past its container and its end was cut off.
  - While the container holds a resizable pane below its preferred size, collapsing or expanding it no longer lays its content out at the preferred size for the length of the slide, and content no longer runs 1px under the pane's border during a slide.
  - In a column group, a collapsed or peeking pane with `side: 'end'` no longer has a stray border on its left edge.
  - Hiding a pane while its peek overlay is open now emits `peek` with `false`, and so does unmounting the group.
  - `setPeeking(id)` does nothing for a pane that is open or hidden. It used to lift an open pane's content out of the layout.
  - A divider drag follows only the pointer that started it, so a second finger no longer moves or ends it, and a divider that goes away no longer ends the drag of another one. Hiding a pane beside the dragged divider ends the drag. The next move used to give the pane that took its place the hidden pane's size. A pointer the browser cannot capture no longer leaves the group in its dragging state.
  - The function `registerIndicator` returns removes only its own registration. It used to remove a newer style with the same id too, and a built-in the style had replaced did not come back. So each registration needs its own call to go away. A style id such as `constructor` is no longer taken for a registered one.
  - The override menu and the `overridden` field of `indicator-menu` no longer report an override when it names a style that is not registered, since the pane follows the next layer.
  - The collapse button no longer submits a form around the group.
  - `mountHeadless` threw on a component with a long run of static markup. It now adds one `#static` node that holds the HTML.

  The docs now give the default `minWidth` and `width`, and say how a collapsing `flex` pane differs.

## 0.4.0

First public release. A Vue 3 pane-layout primitive: N configurable regions in a row or column with
drag-resize, collapse to a rail or other indicator, hidden panes and viewport clamping, themed
through a `--pane-*` CSS variable contract.

### Added

- The `PaneGroup` component, and the controller API (`createPaneGroup`, `providePaneGroup`, `usePaneGroup`, `PaneGroupKey`,
  `DEFAULT_FIXED_WIDTH`) with the `PaneConfig`, `PaneRuntime`, `PaneGroupController`,
  `PaneGroupOptions`, `PaneMode` and `PaneAxis` types.
- Collapsed-pane indicators as a registry: `spine`, `tab`, `peek` and `rail` built in,
  `createPaneIndicatorRegistry`, `createPaneIndicatorPreference` and the matching types.
- `@osdlc/panes-vue/tokens.css`, the default values for the `--pane-*` variables, and
  `@osdlc/panes-vue/style.css`, the component styles.
- `@osdlc/panes-vue/testing/headlessRenderer`: `mountHeadless`, `waitFor` and `StubNode`, for mounting a
  group in a test without a DOM.
- `axis: 'row' | 'column'` on `PaneGroup`, with a horizontal divider that resizes with ArrowUp and
  ArrowDown.
- `keepMounted: true` on a pane config: a hidden pane keeps its DOM, so its content keeps its state.
- `header: false` on a pane config: a collapsible pane without the title and chevron strip.
- A `hidden` pane state, distinct from `collapsed`.
- The package ships compiled `dist/` with declarations, for Node 22 or later and evergreen browsers.
- The experimental exports are `providePaneGroup`, `usePaneGroup`, `PaneGroupKey`,
  `DEFAULT_FIXED_WIDTH`, the indicator registry and built-in styles, and the headless renderer. Every
  other export is stable on the 0.x line. Every export has TSDoc.

## History before the first public release

These versions were never published. They are rebuilt from the git history.

### [0.2.3] - 2026-10-30 (unpublished)

#### Fixed

- A divider drag ends on `pointercancel`, and the divider sets `touch-action: none`.
- Hiding a pane between two others keeps a divider between the two that become adjacent, and the
  overflow clamp reserves its width.
- The overflow clamp shrinks each resizable pane in proportion to its size above its minimum.

### [0.2.2] - 2026-10-27 (unpublished)

#### Added

- `keepMounted` and `header: false` pane options.

### [0.2.1] - 2026-10-27 (unpublished)

#### Added

- `axis: 'row' | 'column'` on `PaneGroup` and `createPaneGroup`, exposed as `controller.axis`, and
  the `PaneAxis` type.

### [0.2.0] - 2026-10-22 (unpublished)

#### Changed

- Breaking: the test helper subpaths were renamed. `./tests/headlessRenderer` is now
  `./testing/headlessRenderer`.

### [0.1.7] - 2026-09-28 (unpublished)

#### Changed

- Pane focus ring behaviour matches the window and sidebar designs.

### [0.1.6] - 2026-09-12 (unpublished)

#### Fixed

- A collapsed pane offers its own way back (an expand control).

### [0.1.5] - 2026-09-10 (unpublished)

#### Added

- A `hidden` pane state, distinct from `collapsed`.
- A subdued pane focus ring, with a full-strength ring token kept above the region
  content.
- Rounded pane corners as a themeable axis (`--pane-radius`).

### [0.1.4] - 2026-09-06 (unpublished)

#### Fixed

- The pane focus ring stays above the region content.

### [0.1.3] - 2026-09-06 (unpublished)

#### Added

- A `./tests/headlessRenderer` test helper export.

#### Fixed

- A divider drag between two resizable panes applies each side through its own constraints.
- Reservations and events that disagreed with what actually rendered.

### [0.1.2] - 2026-08-27 (unpublished)

#### Changed

- Pane tokens follow the app theme rather than the OS colour scheme.

### [0.1.1] - 2026-08-22 (unpublished)

#### Added

- Pane indicators and an indicator menu .

### [0.1.0] - 2026-07-18 (unpublished)

#### Added

- Initial Vue 3 pane-layout primitive: N configurable regions with drag-resize, collapse to a rail
  and viewport clamping, themed through a `--pane-*` CSS variable contract.
