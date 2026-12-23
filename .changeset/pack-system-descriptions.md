---
'@osdlc/pack-system': patch
---

Fixed: descriptions and one `meta` list in the pack, which `pack.json`, the types and the JSON Schemas carry, and the README. The kinds, relations, properties and patterns are unchanged.

- `AspectCategory`: the `lang` value's `meta.on` lists `repo`, where the engine that fills the model already puts language aspects.
- `Concern`: principles belong to `business`, not `architecture`, as the `principle` kind's layer says.
- `Loc` and `LocStats.byRole`: `byRole` counts every file group, not source and test files only. The description no longer promises the `FILE_GROUPS` order of `@osdlc/code-stats`, which producers do not follow.
- `calls` rolls up from a package or a repo. `contained_by` can also be written as `contains` edges.
- `library`: versions are on the edges to it, the range on `depends_on` and the resolved version on `calls`. `tool`: the node holds no version. `module.language` no longer names a package that is not published.
- `Aspect`: the pattern does not check that the category is an `AspectCategory`.
- README: which keys a strict kind lets through, which kinds are roots, what `./types` holds, the id of a `capability`, and what `validate` checks of a reference whose target kind declares no `id` pattern.
