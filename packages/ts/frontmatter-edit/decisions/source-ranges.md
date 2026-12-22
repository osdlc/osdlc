# Find each key by its source range

## Decision

The package parses the block with `yaml` only to read the source range of each top-level key. It does not print the parsed document.

## Why

A library that prints a parsed document again changes lines that nobody edited. It re-indents lists, re-quotes strings and folds long lines. The range of a key gives the first and last line of its value, so the package can replace those lines and copy the rest.

A removed key keeps the comment lines above it. Those lines are not in the range of the key, and the package does not guess which comment belongs to which key.

## Consequences

- Only top-level string keys are found. Nested keys are not supported.
- YAML that does not parse is refused with a `FrontmatterEditError`. The package does not try to repair it.
- A cut or replaced line can change how the lines around it are read, for example when the removed key has an anchor that another key uses. So the package parses the edited block too, and refuses the edit when another key would have a different value.
