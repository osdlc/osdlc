---
title: Section content
description: Which blocks a section's content leaves read, how to select one by its label, how to refuse the rest, and how to accept None.
---

A section's `content` declares the block the section must hold: one leaf, such
as `list(...)`, or a record of leaves bound to blocks by `^anchor` id or by
label. This page says which blocks a leaf reads, how to select a labelled
part of a section, how to refuse the other blocks, and how to let a `None.`
paragraph stand in for a list or table.

## Which block a leaf reads

- A single leaf reads the section's **first table, list, code block or
  paragraph**, skipping block quotes, HTML, thematic breaks and definitions.
  The structure plane checks its kind (`structure/block-missing`,
  `structure/block-kind`), and the content plane checks its data (columns,
  rows, items, language, words).
- A leaf in a `content` record reads the block whose `^anchor` is the record
  key.
- A leaf with `label`, single or in a record, reads the block after its label
  paragraph (see [Labelled parts](#labelled-parts)).

Blocks are the section's own top-level content, up to its first subsection. A
standalone `^anchor` line is not a block.

## Labelled parts

A hand-written section often holds several parts, each a label paragraph and
then its own list, or a one-line answer:

```md
## Evidence

Sources read:

- a ticket
- a file

Searches that returned nothing: None.
```

Set `label` on a leaf to read such a part by its label, with no `^anchor`
marker in the document:

```ts
section('Evidence', {
  content: {
    sources: list({ label: 'Sources read', minItems: 1 }),
    searches: list({ label: 'Searches that returned nothing', orNone: true }),
  },
})
```

```yaml
- section: Evidence
  content:
    sources:
      list:
        label: Sources read
        minItems: 1
    searches:
      list:
        label: Searches that returned nothing
        orNone: true
```

The label paragraph is the section's first paragraph whose text, trimmed,
equals the label or starts with the label and a `:`. Both are compared
without one trailing `:`, trimmed again, ignoring case, after inline markup is
flattened:

| Paragraph | `label: Sources read` on a `list` leaf with `orNone: true` |
| --- | --- |
| `Sources read:` | the label; the leaf reads the next block |
| `**Sources read**` | the label; the leaf reads the next block |
| `sources read :` | the label; the leaf reads the next block |
| `Sources read: None.` | the label; the leaf reads `None.` |
| `Sources read: listed below.` | the label; the leaf reads the next block |
| `Sources we read:` | not the label |

The block after the label paragraph is the next table, list, code block or
paragraph, skipping what a single leaf skips (an HTML comment, for example).
The label paragraph of another leaf in the same `content` record ends the
search, so a part left empty gets `structure/block-missing` instead of
reading the next part's label as its answer.

When the paragraph goes on after the label's `:`, the leaf reads the rest
instead, as a paragraph placed on the label paragraph's line, if the leaf
takes a paragraph there: a `maxWords` leaf always does, and a `list` or
`table` leaf when its `orNone` accepts the rest. That is how a one-line answer
such as `Searches that returned nothing: None.` satisfies a list leaf with
`orNone`. Any other rest is part of the label paragraph, and the leaf reads
the next block, so `Sources read: listed below.` followed by a list reads the
list.

| Document | Finding |
| --- | --- |
| no paragraph with the label | `structure/block-missing`, on the heading |
| the label paragraph and no block for the leaf after it, before another leaf's label | `structure/block-missing`, on the label paragraph |
| a block of the wrong kind after the label | `structure/block-kind`, on that block |

A label that is empty once read this way, such as `':'`, throws
`ContractBuildError` (`contract/leaf-label`); in YAML it is a load error.

The selected block's data is checked as for any leaf. A record key still names
its entry: a table entry's field in the typed model is the key, and a label
leaf reads no `^anchor`. In the typed model an accepted `None.` answer on the
label line reads as an empty list or table right after the label paragraph.
`table`, `list` and `code` take `label`, and so does `maxWords(n, { label })`
in code; a YAML `maxWords` leaf is a number and has none.

## Extra blocks

By default a leaf reads its block and ignores the rest of the section, so
prose after a list, or a second list, is never checked. Set `extraBlocks` on
the section to refuse them:

| `extraBlocks` | Blocks no leaf reads |
| --- | --- |
| `'ignore'` (default) | allowed |
| `'error'` | one `structure/extra-block` finding each |

The finding is placed on the extra block's line, names the section in
`section`, and carries the section's `description` as its hint.

```ts
section('Releases', {
  content: list({ everyItem: z.string().regex(/^\d{4}/), minItems: 1 }),
  extraBlocks: 'error',
})
```

```yaml
- section: Releases
  extraBlocks: error
  content:
    list:
      items: { type: string, pattern: '^\d{4}' }
      minItems: 1
```

What counts as extra:

- **One leaf:** every block except the one the leaf reads, the first table,
  list, code block or paragraph. That block is never extra, even when it is of
  the wrong kind; that is `structure/block-kind`.
- **A `content` record:** every block that carries none of the record's
  anchors and is not read by a labelled leaf.
- **A leaf with `label`:** the label paragraph and the block the leaf reads
  after it are both read, so neither is extra.
- **No `content`:** every block. Use this for a section that must hold only
  subsections:

  ```yaml
  - section: Parts
    extraBlocks: error
    sections:
      - section: Part
        minContains: 0
  ```

Only content a reader sees is counted: tables, lists, code blocks, paragraphs
and block quotes. HTML (most often a comment), thematic breaks and link or
footnote definitions are never extra.

`extraBlocks` goes on a `section` or a `oneOf`, in code and in YAML. It does
not reach into subsections: each one sets its own.

## None in place of a list or table

Some sections are usually empty: open questions, waivers, follow-ups. Writing
`None.` there is clearer than deleting the heading, but a `list` or `table`
leaf would report the paragraph as `structure/block-kind`. Set `orNone` on the
leaf to accept it:

```ts
section('Waivers', { content: list({ minItems: 1, orNone: true }) })
section('Files', { content: table({ columns: ['Path', 'Change'], orNone: ['None', 'N/A'] }) })
```

```yaml
- section: Waivers
  content:
    list:
      minItems: 1
      orNone: true
- section: Files
  content:
    table:
      columns: [Path, Change]
      orNone: [None, N/A]
```

`orNone: true` is the same as `orNone: ['None']`. The block the leaf reads (the
section's first, or the anchored one) satisfies the leaf when it is a
paragraph whose text, trimmed, with one trailing `.` removed and trimmed
again, equals one of the words, compared without case. The words are read the
same way, so `N/A.`, `N/A .` and `N/A` are one word. Inline markup is flattened first, so `*None.*`
matches. The match is plain text, not a regular expression. A word that is
empty once read, such as `''` or `' . '`, would match an empty paragraph (an
image alone in one), so it and an empty list of words throw
`ContractBuildError` (`contract/leaf-or-none`); in YAML they are a load
error.

| Paragraph | `orNone: true` | `orNone: [N/A]` |
| --- | --- | --- |
| `None.` | accepted | `structure/block-kind` |
| `none` | accepted | `structure/block-kind` |
| `N/A` | `structure/block-kind` | accepted |
| `None..` | `structure/block-kind` | `structure/block-kind` |
| `None yet.` | `structure/block-kind` | `structure/block-kind` |

An accepted paragraph gets no content checks: `minItems`, `everyItem`,
`columns`, `minRows`, `cells` and `extraColumns` do not run. A real list or
table is checked as before.

In the typed model the paragraph reads as an empty block of the leaf's kind,
in its place in the section:

- a list leaf: an entry in `lists` with `items: []`, `length: 0` and
  `ordered` from the leaf;
- a single table leaf: the section's key holds a `TableView` with the leaf's
  declared `columns` and no rows, as for a real table;
- an anchored table leaf in a `content` record: the field named by the anchor
  holds that empty `TableView`.

`text()` still includes the paragraph, and `byAnchor` still returns it as a
`ParagraphView`.

`orNone` works on a single leaf and on an anchored leaf of a `content` record,
where the paragraph carries the anchor (`None. ^risks`). With
`extraBlocks: 'error'`, the accepted paragraph is the block the leaf reads, so
it is not extra.
