# @osdlc/calendar-layout

## [0.1.0] - 2026-12-24

First release. Where events sit in a calendar, as numbers, in plain TypeScript.

- `splitByDay` and `eventsByDay` give each day its events in a time zone.
- `layoutDay`, `hourRows`, `nowLine` and `gridHeight` place a day on a time grid, with lanes for
  overlapping events, a "+N" fold past `maxLanes`, and a choice of scale for days that change the
  clocks.
- `layoutBars` places events as bars across a week of a month or an all-day row.
- `viewDays`, `monthGrid`, `shiftAnchor` and `viewHolds` say what a view shows and how it pages.
