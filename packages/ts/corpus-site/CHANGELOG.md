# @osdlc/corpus-site

## [Unreleased]

## [0.2.2] - 2026-12-28

### Changed

- Updated dependencies:
  - @osdlc/corpus-schema@0.11.0
  - @osdlc/markdown-render@0.8.8

## [0.2.1] - 2026-12-25

### Changed

- Updated dependencies:
  - @osdlc/corpus-schema@0.10.0

## [0.2.0] - 2026-12-23

### Changed

- Updated dependencies:
  - @osdlc/corpus-schema@0.9.1
  - @osdlc/markdown-render@0.8.5

### Fixed

- b1e5373: **Breaking:** a type's data file and page show every value a record holds, settings that were ignored now work, and the config check stops for two mistakes it let through.

  **What to check when you update.** The build now stops for a `defaultFilters` name that is not one of the type's filters, where it was ignored, and for an empty word in `searchSynonyms`, which made the search page run out of memory. In `data/types/<type>.json`, the value of a path through a list, such as `steps.tool`, is a list with a value from each item, and its field has `"list": true`; it was the first item's value alone. A field with a `mark`, `show` or `linkText` is no filter unless its `control` is `search`: its filter missed records before. A type that inherits fields with a `$ref` to its parent's `$defs` may get other default columns and filters, now that their kind is known; name `columns` and `filters` to choose them, and list a field there that `defaultFilters` names. A title or summary may read differently, since a place inside an object or a list now gives an enum's label and a date in words, and text that is one whole link gives the link's text, which is also what the search index then holds.

  **Values.** A URL longer than 160 characters is no longer cut in a type's data file, where the cut made a broken link. A `mailto:` URL is a link on a record page, as it was in a table. A date format leaves text that only starts with a date, such as `2026-01-02/2026-02-03`, as it is. A link written with escapes, `<...>`, parentheses or a title is read as the validator reads it. A Markdown link inside an object or a list now reaches a record of a referenced corpus, opens in a new tab when that corpus has an `href`, and is text when the record's type is hidden. A `$ref` of a field that a type inherits, and a `$ref` to another `$ref`, are followed.

  **Config.** `sort` works for a field that is neither a column nor a filter; it was ignored. `hidden` also takes a field out of a type's own `columns`, and a dotted one out of the object that holds it, on the page, in a template and in the search index. The JSON file of a record still holds its data whole. `order` places the default filters. `mark` works for a field inside an object. `fields` accepts the name of a `derived` field. `distinct` counts two records with the same title as two. `groupRowsBy` accepts `title`, `id` and `name`, as the check already said. A place written `{ year }`, with spaces, is filled, and a value that itself reads as a place is not filled again. In `show`, brackets with nothing left in them and a separator such as a comma with nothing in front of it go with the empty place, and a template with no value to show keeps the link. A root heading such as `# C#` keeps its last `#`. A matrix cell holds a record once.

  **Search and filters.** The search index keeps underscores inside a word, so `CLAUDE_HOME` in a body is found, and a `<` with a space after it no longer drops the text up to the next `>`. `search` with a `type` the index does not have finds nothing, not everything. A number filter ignores a bound that is not a number, a value named `constructor` is counted right, and numbers in a select, and numbers and dates on a matrix or above the groups of a related table, come in their own order; the groups of a related table and the row groups of a matrix put `Step 2` before `Step 10`. A text box finds text in an object or beside a link.

  In `astro dev`, a change in a folder beside the corpus whose name starts with the corpus folder's name no longer reloads the site.

## 0.1.4

### Patch Changes

- Updated dependencies [ea5311a]
  - @osdlc/corpus-schema@0.9.0

## 0.1.3

### Patch Changes

- Updated dependencies [2e6ae37]
  - @osdlc/corpus-schema@0.8.0

## 0.1.2

### Patch Changes

- Updated dependencies [0a7762c]
  - @osdlc/corpus-schema@0.7.0

## 0.1.1

### Patch Changes

- Updated dependencies [fb0034a]
- Updated dependencies [3e9f995]
- Updated dependencies [f9fc6f0]
- Updated dependencies [54690ce]
  - @osdlc/corpus-schema@0.6.0
  - @osdlc/markdown-render@0.8.3

## 0.1.0

### Minor Changes

- 3fe69f6: The first release of `@osdlc/corpus-site`: an Astro integration that publishes a corpus-schema
  corpus as a static site. `corpusSite({ root })` adds a home page, a page for each type with
  filters, sorting and pages, a page for each record with its fields, body, files and backlinks, and
  a search page. `defineCorpusSite` describes types and fields: labels, help, notes and longer
  explanations in the filter controls, badge colours, columns, filters and sections. It also
  describes object and list values as columns, counts worked out at build time, tables of related
  records on a record page, a matrix page that crosses two fields of a type, default filters,
  fields of a referenced record shown beside its link, URLs as links out, and search weights and
  synonyms. The build
  writes the corpus as JSON files with a fixed layout, and `@osdlc/corpus-site/client` and
  `@osdlc/corpus-site/components` export the composables and Vue components for pages of your own.
  It needs `astro` 7, `@astrojs/vue` 7 and `vue` 3.5. Licence `MIT OR Apache-2.0`.
