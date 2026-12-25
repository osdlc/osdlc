# Name, licence and first version

## Decision

- The package is `@osdlc/command-palette`.
- The licence is `MIT OR Apache-2.0`, as for every library in this repository.
- The first published version is 0.1.0.

## Why

On 2026-12-23 npm had no `@osdlc/command-palette`. The unscoped `command-palette` is an unrelated
package last changed in 2022, and `@command-palette/vue` is a set of Vue components at 0.0.1. The
scope tells them apart.

## Consequences

- 0.x means a minor release may break an export. The CHANGELOG lists each such break.
