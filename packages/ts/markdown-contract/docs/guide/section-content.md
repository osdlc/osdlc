---
title: Section content
description: Which blocks a section's content leaves read, and how to refuse the rest.
---

A section's `content` declares the block the section must hold: one leaf, such
as `list(...)`, or a record of leaves bound to blocks by `^anchor` id. This
page says which blocks a leaf reads and how to refuse the others.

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

- **One leaf:** every block after the first. The first block is never extra,
  even when it is of the wrong kind; that is `structure/block-kind`.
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

`extraBlocks` goes on a `section` or a `oneOf`, in code and in YAML. It does
not reach into subsections: each one sets its own.
