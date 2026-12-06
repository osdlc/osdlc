---
"@osdlc/corpus-schema": minor
---

`x-files`, a new schema keyword: a type lists, by pattern, the files its type folder may hold besides its records. It has two lists. `record` covers the files a record folder owns, with paths from that folder, and `type` covers every other file that is not a record. A list that is present allows only what it names, an empty list allows no file, and a list that is absent leaves its level free. In a pattern `*` and `?` match within one path part and `**` matches any number of parts; a pattern with no `/` matches a file name at any depth. A file must pass the list of every type up its chain, so a type built with `x-extends` or `uses` can only narrow. A file that matches no pattern is an error: `<file>: (file): matches no pattern in x-files.record of type <type>`. Corpora with no `x-files` are checked as before.
