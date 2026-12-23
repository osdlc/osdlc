# @osdlc/calendar-layout

Where events sit in a calendar, as numbers. Drawing a calendar takes more than sorting events by
time: overlapping events need lanes side by side, an event over midnight belongs to two days, "+3
more" needs a line of its own, and two days a year have 23 or 25 hours. This package works that
out and gives you pixels, lanes and columns. You draw them with whatever you like.

It is plain TypeScript with no dependencies, no DOM and no markup. Every function is pure, and takes
the time zone as an argument.

Do not use it when you want a finished calendar component, or need recurring events expanded: it
takes the events you already have.

## Install

```sh
npm install @osdlc/calendar-layout
```

The package is ESM only. It runs in evergreen browsers and in Node.js 22 or later.

## Quick start

An event has a `start`, an `end` and, when it is all-day, `allDay: true`. Any other fields are
yours, and come back as you gave them.

```ts
import { type DayGrid, layoutDay, splitByDay } from '@osdlc/calendar-layout'

const events = [
  { title: 'Stand-up', start: '2026-11-23T15:00:00Z', end: '2026-11-23T15:30:00Z' },
  { title: 'Review', start: '2026-11-23T15:15:00Z', end: '2026-11-23T16:00:00Z' },
  { title: 'Conference', start: '2026-11-23', end: '2026-11-25', allDay: true },
]
const timeZone = 'America/Chicago'

for (const { day, banners, segments } of splitByDay(events, ['2026-11-23'], timeZone)) {
  const grid: DayGrid = { day, timeZone, hourPx: 48, hours: { from: 7, to: 21 } }
  const { events: placed } = layoutDay(segments, grid)

  banners.map((event) => event.title) // ['Conference'], for the row above the grid
  placed.map((p) => [p.event.title, p.top, p.height, p.lane, p.lanes])
  // [['Stand-up', 96, 24, 0, 2], ['Review', 108, 36, 1, 2]]
}
```

`top` and `height` are pixels. A box starts `lane / lanes` of the way across the column and is
`1 / lanes` wide:

```ts
const style = {
  top: `${p.top}px`,
  height: `${p.height}px`,
  left: `${(p.lane / p.lanes) * 100}%`,
  width: `${100 / p.lanes}%`,
}
```

## The time grid

Give one `DayGrid` to `layoutDay`, `hourRows`, `nowLine` and `gridHeight`, and what they place lines
up:

| Function | What it gives |
| --- | --- |
| `layoutDay(segments, grid, options)` | A box for each event, and for each "+N" |
| `hourRows(grid)` | The hour lines, with the hour each one reads |
| `nowLine(now, grid)` | How far down the current time is, or `null` when it does not show |
| `gridHeight(grid)` | The height of the column |

`minHeightPx` keeps short events readable, and `maxLanes` folds the events that do not fit into
"+N" boxes. The
[time grid guide](./docs/guide/time-grid.md)
covers both, and the days that change the clocks.

## Months and all-day rows

`layoutBars` lays events out as bars across days in a row. With `maxLanes`, a day with too many
events keeps its last line free for "+N more":

```ts
import { layoutBars, monthGrid } from '@osdlc/calendar-layout'

const maxLanes = Math.floor((cellHeight - dayNumberHeight) / barHeight)

for (const week of monthGrid('2026-11-23')) {
  const days = week.map((d) => d.day)
  const { bars, hidden } = layoutBars(events, days, timeZone, { maxLanes })
  // bars[0]:   { event, column, span, lane, startsBefore, endsAfter }
  // hidden[i]: the N of "+N more" on days[i], or 0
}
```

For the row above a week's time grid, pass only the events that `isBanner` accepts, with no
`maxLanes`. `lanes` in the result is the height of the row.

`eventsByDay` lists the events under each day instead, for an agenda or a row of dots. `eventDays` gives the first
and the last day of one event, such as for a label:

```ts
import { eventDays } from '@osdlc/calendar-layout'

const conference = { start: '2026-11-23', end: '2026-11-25', allDay: true }
eventDays(conference, timeZone) // { first: '2026-11-23', last: '2026-11-24' }
```

## Views and paging

A view is `'day'`, `'week'`, `'month'` or `'agenda'`, and its anchor is a day in it.

```ts
import { dayAt, dayBounds, localeWeekStart, shiftAnchor, viewDays, viewHolds } from '@osdlc/calendar-layout'

const options = { weekStartsOn: localeWeekStart('en-US') }
const today = dayAt(Date.now(), timeZone)

const next = shiftAnchor('week', today, 1, options) // a week later
const days = viewDays('week', next, options) // its seven days, from Sunday
viewHolds('week', next, today, options) // false: offer a "Today" button

// The span to ask your server for:
const from = dayBounds(days[0]!, timeZone).start
const to = dayBounds(days.at(-1)!, timeZone).end
```

- A month is always six weeks, so its height does not jump.
- `weekDays: 3` gives a narrow screen three days from the anchor. Any number but 7 does the same.
- Paging a month from the 31st lands on the last day of a shorter month, and stays there on the way
  back. Start from `startOfMonth(anchor)` to avoid that.

The package writes no text. `Intl` has the titles, with days read as UTC:

```ts
const format = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' })
format.formatRange(new Date('2026-11-22'), new Date('2026-11-28')) // 'Nov 22 – 28, 2026'
```

## Days, instants and time zones

- **A day** is a string, `YYYY-MM-DD`, with no time zone. `addDays`, `addMonths`, `daysBetween`,
  `daysFrom`, `startOfWeek`, `startOfMonth`, `weekdayOf` and `isDay` work on days.
- **An instant** is a number, milliseconds since the epoch. `dayAt`, `dayBounds` and `instantAt`
  convert between the two in an IANA time zone.
- **A timed event** needs an offset or `Z` in its `start` and `end`. Without one, JavaScript reads
  the time in the zone of the machine.
- **An all-day event** is best given as days, which keep their dates in every zone. The `end` is the
  day after the last one, as in iCalendar.
- **An event that cannot be read**, such as one with an empty `end`, is left out of every layout.
- **A timed event of 24 hours or more** counts as a banner, next to the all-day ones.

A day that is not `YYYY-MM-DD` or that the calendar does not have throws a `RangeError`. So does a
time zone the runtime does not know, wherever it is used: an all-day event given as days does not
need the zone, so `eventDays`, `layoutBars` and `eventsByDay` do not check it for one.

## Alternatives

- [FullCalendar](https://fullcalendar.io) and [Schedule-X](https://schedule-x.dev) are finished
  calendars with their own markup, styles and interaction. Choose one if its look suits you.
- [d3-scale](https://d3js.org/d3-scale) places times on an axis. It has no lanes, days or bars.

This package exists for applications that draw their own calendars and want one layout under them.

## Stability

Every export is experimental: a minor release may change or remove it, and the CHANGELOG says so.

The experimental exports:

`BarLayout`, `BarOptions`, `CalendarEvent`, `CalendarView`, `DayEvents`, `DayGrid`, `DayLayout`, `DayLayoutOptions`, `EventBar`, `EventSegment`, `FoldedEvents`, `HourRow`, `HourWindow`, `InstantRange`, `MonthDay`, `PlacedEvent`, `ViewOptions`, `Weekday`, `addDays`, `addMonths`, `dayAt`, `dayBounds`, `daysBetween`, `daysFrom`, `eventDays`, `eventsByDay`, `gridHeight`, `hourRows`, `instantAt`, `isBanner`, `isDay`, `layoutBars`, `layoutDay`, `localeWeekStart`, `monthGrid`, `nowLine`, `shiftAnchor`, `splitByDay`, `startOfMonth`, `startOfWeek`, `viewDays`, `viewHolds`, `weekdayOf`

A test compares the list with the `@experimental` tags in the source.

## Licence

`MIT OR Apache-2.0`: under [MIT](./LICENSE-MIT) or [Apache-2.0](./LICENSE-APACHE), at your option.
