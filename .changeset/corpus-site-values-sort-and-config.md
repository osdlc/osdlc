---
"@osdlc/corpus-site": patch
---

Fixes to what a site shows and to what the config check lets through.

**Values.** A path through a list, such as `steps.tool`, keeps the value of every item in a column and a filter, not only the first. A URL longer than 160 characters is no longer cut in a type's data file, where the cut made a broken link. A `mailto:` URL is a link on a record page, as it was in a table. A date format leaves text that only starts with a date, such as `2026-01-02/2026-02-03`, as it is. A link written with escapes, `<...>`, parentheses or a title is read as the validator reads it. A Markdown link inside an object or a list now reaches a record of a referenced corpus, opens in a new tab when that corpus has an `href`, and is text when the record's type is hidden. A `$ref` of a field that a type inherits, and a `$ref` to another `$ref`, are followed.

**Config.** `sort` works for a field that is neither a column nor a filter; it was ignored. `hidden` also takes a field out of a type's own `columns`, and a dotted one out of the object that holds it. `order` places the default filters. `mark` works for a field inside an object. `fields` accepts the name of a `derived` field. `distinct` counts two records with the same title as two. `groupRowsBy` accepts `title`, `id` and `name`, as the check already said. A place written `{ year }`, with spaces, is filled, and a value that itself reads as a place is not filled again. A place inside an object or a list gives an enum's label. In `show`, a bracket around an empty place goes with it, and a template with nothing to show keeps the link. A root heading such as `# C#` keeps its last `#`.

**The build now stops** for a `defaultFilters` name that is not one of the type's filters, where it was ignored, and for an empty word in `searchSynonyms`, which hung the search page.

**Search and filters.** The search index keeps underscores inside a word, so `CLAUDE_HOME` in a body is found, and no longer drops the text between a "less than" sign and the next `>`. `search` with a `type` the index does not have finds nothing, not everything. A number filter ignores a bound that is not a number, a value named `constructor` is counted right, and numbers in a select come in number order.

In `astro dev`, a change in a folder beside the corpus whose name starts with the corpus folder's name no longer reloads the site.
