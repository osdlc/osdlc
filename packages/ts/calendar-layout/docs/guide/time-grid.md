---
title: The time grid
description: Draw a day, or a week of days, with hours down the side.
---

How to draw a day, or a week of days, with hours down the side. Start from the
[README](../../README.md)'s quick start.

## The grid

| Field | Meaning |
| --- | --- |
| `day` | The day the column shows, `YYYY-MM-DD` |
| `timeZone` | An IANA name, such as `Europe/Berlin` |
| `hourPx` | The height of an hour, in pixels |
| `hours` | `{ from, to }`, 0 to 24. The whole day by default |
| `scale` | `'elapsed'` (the default) or `'clock'`: see [clock changes](#clock-changes) |

An event partly outside `hours` is cut, and its `clippedTop` or `clippedBottom` is `true`, so you can
draw an open edge. One wholly outside is left out.

To fit the grid into a height without scrolling, divide it by the number of hours the grid shows,
which is its height at one pixel an hour. A day that changes the clocks can have an hour more or
less:

```ts
const hourPx = height / gridHeight({ ...grid, hourPx: 1 })
```

Columns side by side need one `hourPx`: take the smallest of theirs.

## Lanes

Events that overlap share the width. Events joined by a chain of overlaps, even when the first and
the last do not touch, get the same number of `lanes`, so the edges in a group line up. Each event
takes the first lane that is free, and of two that start together the longer goes first.

`minHeightPx`, 18 by default, is the least height of a box. Overlap is judged by what is drawn: two
short events whose boxes would touch get lanes, though their times do not overlap. An event too near
the bottom for its least height moves up to fit. If a person can press the boxes, use 24 or more,
the least target size in WCAG 2.2.

## Folding into "+N"

`maxLanes` limits the lanes. Events that do not fit go to `folds`, each a box in the last lane:

```ts
const { events, folds } = layoutDay(segments, grid, { maxLanes: 3, minHeightPx: 24 })
folds[0] // { events: [...], top, height, lane: 2, lanes: 3 }
```

An event in the last lane folds too when a folded event overlaps it, since "+N" takes its place. No
"+N" covers a drawn event. Pick `maxLanes` from the width, such as
`Math.max(2, Math.floor(columnWidth / 80))`.

To have the Tab key go down the day, render both lists as one:

```ts
const boxes = [...events, ...folds].sort((a, b) => a.top - b.top || a.lane - b.lane)
```

## Clock changes

On most days that change the clocks, a day has 23 or 25 hours. `scale` says what the grid does then.
On every other day the two are the same.

- **`'elapsed'`** gives a row to each hour that passes. A skipped hour has no row and a repeated one
  has two, and an event is always as tall as it is long. Use it for a day on its own.
- **`'clock'`** gives every day the same rows, one for each hour of the clock. Use it for a week,
  where one column of labels serves every day: 9:00 is at one height in all of them.
  - A skipped hour is an empty row. Its `instant` is that of the row after it, so key rows by `top`.
  - Events in a repeated hour share its row, so they may sit side by side though they do not
    overlap. An event that is under way when the clocks go back covers every time they read during
    it: one from the first 1:30 to the second 1:30 covers the row from 1:00 to 2:00.

With `'elapsed'`, take each label from `hourRows(grid)`, and do not count the rows. In a zone whose
clocks change by half an hour, the rows after the change read half past: `minute` is then 30.
