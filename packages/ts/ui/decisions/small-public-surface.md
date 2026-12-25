# Every export is experimental in the first release

## Decision

A library moved into this repository ships with every public export `@experimental`. That covers each component, composable, utility and type, the headless entry and the test helpers. Each source file carries the tag in its header comment.

## Why

The API was shaped by one set of apps. Outside use will show which names, props and tokens hold up. A stable promise now would be cheap to give and costly to keep. The data grid, the schema form, the property editor and the command palette changed most recently, so they are the likeliest to change again.

## Consequences

- A test fails when a public file lacks the tag, and when the README stops saying that everything is experimental.
- Promoting an export to stable needs a CHANGELOG entry.
- A change to a name or a prop is still listed in the CHANGELOG under "Breaking".
- The first release, 0.11.3, left out the product-specific components that sat beside these in the old home. Later releases added them, and they are experimental like the rest: `DsCaptureBar` in 0.12.0, and `DsPathChange`, `DsPathChangeTree`, `DsAttachmentView`, `DsFileSaveBanners` and `DsDisclosure` in 0.13.0. `DsDisclosure` takes the place of the old notes disclosure and holds any content. See the CHANGELOG.
