# A small public surface, with the rest experimental

## Decision

The package exports the `PaneGroup` component, the controller API, the indicator preference and the
types of the configuration. `Pane`, `PaneDivider`, `PaneIndicator`, `PaneIndicatorMenu`,
`resolvePaneIndicatorStyle` and `PaneIndicatorLayers` are internal and not exported. A Bun-only test
preload is not shipped. The stable exports are the ones hosts use: `PaneGroup`, `createPaneGroup`,
`createPaneIndicatorPreference` and the controller and configuration types. The indicator registry,
the injection helpers and the headless renderer are `@experimental`.

## Why

`PaneGroup` renders the panes and dividers itself, so a host never imports them, and a smaller
surface is cheaper to keep stable. The registry is only needed to add a custom collapsed style, and
the headless renderer is a test aid that may change with Vue's renderer API. The package is built for
Node and browsers, so a Bun-only preload does not belong in it.

## Consequences

- A test checks the README's lists of experimental exports against the `@experimental` tags.
- Promoting an experimental export to stable needs a CHANGELOG entry.
