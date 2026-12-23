---
'@osdlc/pack-schema': minor
---

**Breaking:** Changed: `pack-schema corpus`, `buildCorpus` and `emitCorpusProfile` write each type to `_schema/<type>/<type>.schema.json`, not `<type>/<type>.schema.json`, with `x-abstract: true`, as corpus-schema 0.9 reads a profile. corpus-schema 0.9 reported every type of a profile as out of place.

- Build each profile again with `pack-schema corpus <dir> --out <profile>`. The build writes the types to `_schema/` and removes the old ones it wrote; `--check` reports them as missing and stale until then. A file of your own in an old type folder stays, with a warning, and corpus-schema reports the folder, so move the file out.
- Validate the profile and the corpora that extend it with corpus-schema 0.9 or later. An earlier release does not find types in `_schema/`.
- A path that names a schema file in the profile, or a key of what `emitCorpusProfile` returns, needs `_schema/` in front.
- Two kinds whose folders corpus-schema takes for one type, such as `Notes` and `notes`, are an error. So is a kind whose folder is `_schema`, `_references` or `node_modules`.
