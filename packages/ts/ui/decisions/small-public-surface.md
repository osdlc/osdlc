# Stable by default, with data and forms experimental

## Decision

Core controls, layout and surfaces, overlays except the command palette, the tokens, the appearance composables and the semantic helpers are stable. The data grid, the schema form, the property editor, the command palette, the viz palette and the palette contribution registry are `@experimental`. So are the headless entry and the test helpers.

## Why

The data grid and the schema form landed recently and have little use outside one host. The command palette gained scopes and a sheet mode in the last 30 days. A stable promise on them would be cheap to give and costly to keep.

## Consequences

- A test compares the README list of experimental exports with the `@experimental` tags in the source.
- Promoting an experimental export to stable needs a CHANGELOG entry.
- The product-specific components that sat beside these in the old home, such as a capture bar and a notes disclosure, were not moved. See the CHANGELOG.
