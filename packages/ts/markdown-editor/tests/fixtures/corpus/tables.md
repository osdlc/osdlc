# Release comparison

The 2.x line changed several defaults. The table below tracks each one.

| Setting | Old default | New default | Notes |
| :--- | :---: | ---: | --- |
| `wrap` | **off** | **on** | Long lines now soft-wrap |
| `theme` | `light` | `system` | Follows the OS setting |
| Escapes | `a \| b` | `x \| y \| z` | Pipes inside cells need `\|` |
| Docs | [old guide](https://example.com/v1) | [new guide](https://example.com/v2) | Rewritten for 2.x |

Some cells mix markup: **bold with `code`** and a [link](https://example.com)
survive in the same cell.

## Minimal table

A two-column table with no alignment row decorations:

| Key | Value |
| --- | --- |
| one | 1 |
| two | 2 |

That is everything the migration touches.

## Ragged rows

Hand-edited tables drift from the header's width. All of these still parse:

| A | B | C |
| --- | --- | --- |
| only |
| one | two |
| one | two | three | four |
| open | ended | no trailing pipe
|  padded  |  cells  |
