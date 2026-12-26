/**
 * `@osdlc/calendar-layout`: where events sit in a calendar, as numbers.
 *
 * Plain TypeScript with no dependencies, no DOM and no markup. Every function is pure and takes the
 * time zone as an argument.
 */

export { type BarLayout, type BarOptions, type EventBar, layoutBars } from './bars.ts'
export {
  addDays,
  addMonths,
  daysBetween,
  daysFrom,
  isDay,
  localeWeekStart,
  startOfMonth,
  startOfWeek,
  type Weekday,
  weekdayOf,
} from './days.ts'
export {
  type CalendarEvent,
  type DayEvents,
  eventDays,
  eventsByDay,
  type EventSegment,
  isBanner,
  splitByDay,
} from './events.ts'
export {
  type DayGrid,
  type DayLayout,
  type DayLayoutOptions,
  type FoldedEvents,
  gridHeight,
  type HourRow,
  hourRows,
  type HourWindow,
  layoutDay,
  nowLine,
  type PlacedEvent,
} from './timeGrid.ts'
export {
  type CalendarView,
  monthGrid,
  type MonthDay,
  shiftAnchor,
  viewDays,
  viewHolds,
  type ViewOptions,
} from './views.ts'
export { dayAt, dayBounds, instantAt, type InstantRange } from './zone.ts'
