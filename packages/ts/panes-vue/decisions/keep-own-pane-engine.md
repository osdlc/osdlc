# Keep our own pane engine instead of reka-ui's Splitter

## Decision

`@osdlc/panes-vue` continues as its own library. It does not wrap or adopt the Splitter of `reka-ui`.

## Why

Checked on 2026-12-19. `reka-ui` 2.12.0 (MIT) has `SplitterGroup` and `SplitterPanel`: resizable
panels, `collapsible` with `collapsedSize`, minimum sizes, orientation, keyboard support, and pixel
sizes through `sizeUnit`. It is not sufficient for the job this package does, because it lacks:

- a registry of collapsed-pane indicators, with a hover overlay that docks on click,
- `keepMounted` across hide and show,
- a reactive controller for the whole group (`toggle`, `resize`, `hide`, `show`, `focus`),
- clamping of the panes against their container,
- a renderer that mounts a group without a DOM, for tests.

The other Vue libraries found are narrower still: `splitpanes` has no collapse to a strip,
`vue-resizable-panels` and `vue-panes` have had no release since 2023, and `paneforge` is for Svelte.

## Consequences

- The README's Alternatives section names `reka-ui` as the choice for a host that needs only
  accessible resizing.
- This is reopened if `reka-ui` gains an indicator registry, a group controller and container
  clamping.
