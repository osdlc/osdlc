# The public surface of 0.1.0

## Decision

- The core exports the functions that the Vue layer is made of, so that another UI layer can use
  them.
- `./vue` returns state and attributes, and renders nothing.
- The package matches no keyboard shortcuts. An application opens the palette with a library such as
  TanStack Hotkeys, which is not a dependency.
- `filter` takes a value or a ref, but not a getter, because a function there is a ranker. It is not
  split into two options, so that it matches `filterGroups`.

## Why

Palettes differ in markup and share behaviour, so the behaviour is what is worth sharing. Matching
shortcuts across keyboard layouts and systems is a job of its own, which an established library
does.

## Consequences

- Two limits can be lifted later: `onSelect` always closes the palette, and a palette that is mounted
  already open starts with no active row.
