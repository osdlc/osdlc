---
"@osdlc/package-checks": minor
---

Added: `package-checks ts-api [<package dir> ...]` checks that a breaking change to the API of a TypeScript package on npm comes with a breaking changeset. It compares the built type declarations of each entry point with the package's latest release on npm, through the TypeScript compiler API, and fails when an entry point, an export, a property, a method or an enum member is removed, an optional property becomes required, a function needs more arguments or takes fewer, or a type that callers pass in gains a required property, unless a changeset gives the package the breaking bump (minor before 1.0, major from 1.0) and has a `**Breaking:**` line. A private package, and one with no release on npm, is skipped. `apiBreaks`, `tsApiCheck` and the changeset helpers are exported too. `typescript` is now a dependency.
