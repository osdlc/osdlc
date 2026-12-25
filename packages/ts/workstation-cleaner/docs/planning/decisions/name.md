---
type: decision
state: accepted
created: 2026-12-21
---

# The package is `@osdlc/workstation-cleaner`

## Question

What is the package and its command called?

## Options

- **`host-cleaner`**, the name it had up to 0.4. "Host" has many
  meanings (a server, a container host, a web host), and this tool is for
  none of them.
- **`workstation-cleaner`**, published as `@osdlc/workstation-cleaner`.
  Chosen.

## Decision

The package is `@osdlc/workstation-cleaner` on npm, and the command is
`workstation-cleaner`. Its folders and variables use the same name
(`~/.config/workstation-cleaner/`, `WORKSTATION_CLEANER_*`). The package was
renamed from `@osdlc/host-cleaner` in 0.5.0. Nothing under the old name is
read; every command warns when it finds a config or variables under it. The
owner confirmed the name on 2026-12-21, after 0.10.3 was published.

## Why

- It names the machine it cleans: a developer's own workstation, not a
  server, and not one repository.
- The name is free where it could clash: unscoped on npm, crates.io, PyPI
  and Homebrew, and as a GitHub user or organisation (checked 2026-12-21).
  The `@osdlc` scope is this project's.
- It is published. A new name now means a new package and a deprecation of
  this one.

## Reopen if

The name turns out to clash with another project's, or a trademark.
