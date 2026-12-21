# Internal helpers stay out of the public API

## Decision

The entry points do not export these helpers: `generate`, `outOfDate`, `REF_FORM`,
`CONSTRAINT_BASE`, and from `./ir` `packOf`, `foreignKey`, `foreignKeySource`, `pascal` and
`isAlias`. They live in `src/names.ts` or stay in their own module. `checkValue` and `folderOf` stay
public.

## Why

A smaller surface is cheaper to keep stable. The package is the only user of the hidden helpers.
`checkValue` and `folderOf` stay because other packages in this project already import them: a pack
test that checks one value against one spec uses `checkValue`, and a profile test uses `folderOf`.

## Consequences

- A consumer that needs a hidden helper asks for it with a use case. It then gets TSDoc, a tag and
  an example.
- The `export type *` lines for the pack format and the IR are explicit lists. A new internal export
  of those modules does not become public by accident.
