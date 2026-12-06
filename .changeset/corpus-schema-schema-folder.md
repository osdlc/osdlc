---
"@osdlc/corpus-schema": minor
---

Breaking: types move to `_schema/`. A type is now a folder in `_schema/` at the corpus root that holds its schema file, `_schema/tasks/tasks.schema.md`, and its records sit in the type folder, the folder at the corpus root with the type's name. A schema file left in the folder of its records, `tasks/tasks.schema.md`, is an error that names the fix. `corpus-schema migrate [<folder>...]`, and `migrateCorpus(root)` in the library, move a corpus to the new layout: they move each schema file, rewrite the relative links the move would break, and mark a type whose folder held only its schema file. Run `migrate` on each corpus, then `sync` for the `_references/` copies.

`x-abstract`, a new schema keyword: a type with no type folder says `x-abstract: true` at the root of its schema. A type with no type folder and no `x-abstract: true` is an error, and so is a type folder whose type says it. So a type folder that is renamed is reported, not left unchecked. `newRecord` refuses an abstract type, and a loaded type has `abstract`.

A folder in `_schema/` with no schema file named after it is an error, and so is a corpus nested in `_schema/`. Other files in a type's `_schema/` folder are narrative. With `uses`, the error for a type that also has a schema is now reported for a type in `_schema/` named after the used type.
