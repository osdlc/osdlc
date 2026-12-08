---
title: Section content
description: Which blocks a section's content leaves read, how to refuse the rest, and how to accept None.
---

A section's `content` declares the block the section must hold: one leaf, such
as `list(...)`, or a record of leaves bound to blocks by `^anchor` id. This
page says which blocks a leaf reads, how to refuse the others, and how to let
a `None.` paragraph stand in for a list or table.

## Which block a leaf reads

- A single leaf reads the section's **first block**. The structure plane
  checks its kind (`structure/block-missing`, `structure/block-kind`), and the
  content plane checks its data (columns, rows, items, language, words).
- A leaf in a `content` record reads the block whose `^anchor` is the record
  key.

Blocks are the section's own tables, lists, code blocks and paragraphs, up to
its first subsection. A standalone `^anchor` line is not a block.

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
  anchors.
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
paragraph whose text, trimmed and with one trailing `.` removed, equals one of
the words, compared without case. The words are read the same way, so `N/A.`
and `N/A` are one word. Inline markup is flattened first, so `*None.*`
matches. The match is plain text, not a regular expression.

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
