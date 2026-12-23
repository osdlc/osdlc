---
'@osdlc/pack-schema': patch
---

Fixed: bugs in the loader, compiler, readers, emitters and builds, and wrong statements in the README and TSDoc.

- `corpus` and `buildCorpus` no longer write outside the profile folder when a kind's folder (`document.type`, when it gives no `document.folder`) or, in a `pack.json`, the pack's id is a path. A folder that cannot be a corpus-schema type folder is now an error, as are two kinds that share a folder, which `buildCorpus` threw. So is a `pack.json` whose `pack` is not a pack id.
- `build`, `check` and `corpus` refuse a symbolic link at any path a build writes, and an output folder that is a link to nothing. They wrote through the first and threw on the second.
- An error about a declaration of an included file, of a pack read from `pack.json`, or of the default of an augmented prop names the file it is in. It named another file, or none.
- `compile` returns an error where it threw: a default or a `where` value of a prop whose pattern is not valid, a record default that contains itself without end, and a ref that stores a relation of a pack that was not given.
- An alias that contains itself, such as `Tree: { map: { type: Tree } }`, no longer overflows the stack in `emitZod` or in the types of another pack, and its own type compiles.
- `types.ts` compiles when a pack declares a type named `Record` or `Array`, or a value with a line break. `packs.ts` imports packs such as `a-1` and `a1` under names of their own. A pack that requires one with `-` before a digit in its id, such as `iso-27001`, shows drift until it is built again.
- A rule that two bases inherit from one record is checked once. `contains` accepts a list named by an alias, and the JSON Schema accepts `null` for a nullable list under `contains`, as the validator does. A record's rule may compare a ref in the wikilink form.
- The validator takes neither a `__proto__` key in a value nor what every object inherits, such as `constructor`, for a prop.
- `emitZod` fills the defaults of a record inside a default, unless `props` or `types` replaces a schema there, and gives each parse its own copy.
- A file that two `include` globs match is read once.
