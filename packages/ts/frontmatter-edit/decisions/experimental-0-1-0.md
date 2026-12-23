# Every export is experimental in 0.1.0

## Decision

All exports of version 0.1.0 carry `@experimental`. The package supports every platform that Node.js 22 supports, and it states no `os` field.

## Why

The package has no release history, and no other package in this repository uses it. The error codes and the value types may change after more use. A test compares the README list with the tags.

## Consequences

- Any release may change an experimental export. The CHANGELOG lists the change.
- The package moves an export to stable in a later minor release, when it has been used for some time.
