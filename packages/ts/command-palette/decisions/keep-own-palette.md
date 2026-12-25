# Publish our own palette behaviour instead of adopting a component library

## Decision

`@osdlc/command-palette` is its own library. It does not wrap or adopt `cmdk-vue` or `reka-ui`.

## Why

Checked on 2026-12-23. `cmdk-vue` 1.0.0 (MIT) is the closest: unstyled Vue parts with filtering,
ranking and arrow keys. It is not sufficient for the job this package does, because:

- its rows are its own components, so a palette cannot keep the markup it has,
- it has no core that works without Vue,
- it has no scope chips, async sources, announced result counts, rows added by a page, or recents.

The listbox and combobox of `reka-ui` 2.12.0 (MIT) own their elements too, and leave the palette
behaviour to the caller. `@rozie-ui/command-palette-vue` 0.5.6 (MIT) is a finished overlay.
`@command-palette/vue` 0.0.1 declares no licence.

## Consequences

- The README's Alternatives section says when to choose another library.
