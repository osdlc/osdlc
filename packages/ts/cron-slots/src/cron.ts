/**
 * cron — a five-field cron parser and next-slot search.
 *
 * Fields: minute hour day-of-month month day-of-week. Each field takes `*`,
 * lists (`1,5`), ranges (`1-5`), steps (`*\/15`, `1-30/5`, `10/5`), and month
 * and weekday names (`jan`, `mon-fri`). Weekday 7 is Sunday. When both
 * day-of-month and day-of-week are restricted a day matches if EITHER does;
 * otherwise both must. Only a bare `*` leaves a field unrestricted. Vixie cron
 * differs there: it also counts `*\/2` as unrestricted.
 *
 * Slots are searched in naive wall-clock space (see ./zone.ts), then mapped
 * to instants. At a daylight-saving fall back, a wall-clock reading occurs
 * twice; the rule follows Vixie cron:
 *  - an entry whose hour field matches exactly ONE hour (`30 1 * * *`) is a
 *    fixed-time entry: the repeated reading collapses to one slot, the first;
 *  - an entry whose hour field matches more than one hour (`*`, ranges, lists,
 *    steps) runs on real elapsed time: each repeated reading is a distinct
 *    instant and a slot, so `0 * * * *` keeps running through the repeated hour.
 * At a spring forward, a reading inside the gap fires once, at the first valid
 * minute after it.
 */

import { assertInstant, instantsOf, naiveOf, offsetOf } from './zone.ts'

const MINUTE = 60_000
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']
const SEARCH_YEARS = 8 // covers a Feb 29 slot; an impossible date (Feb 31) ends the search

/**
 * A parsed expression: the values each field allows.
 *
 * @experimental
 */
export interface CronSpec {
  readonly minutes: ReadonlySet<number>
  readonly hours: ReadonlySet<number>
  readonly daysOfMonth: ReadonlySet<number>
  readonly months: ReadonlySet<number>
  readonly daysOfWeek: ReadonlySet<number>
  /** The field was `*`, so it does not restrict the day match. */
  readonly domAny: boolean
  readonly dowAny: boolean
}

/**
 * Why `parseCron` refused an expression.
 *
 * @experimental
 */
export class CronParseError extends Error {
  override readonly name = 'CronParseError'
}

function parseValue(token: string, names: readonly string[] | null, base: number): number {
  if (/^\d+$/.test(token)) return Number(token)
  const i = names?.indexOf(token.toLowerCase()) ?? -1
  if (i < 0) throw new CronParseError(`unrecognised value "${token}"`)
  return i + base
}

function parseField(
  text: string,
  min: number,
  max: number,
  names: readonly string[] | null = null,
  nameBase = 0,
): Set<number> {
  const values = new Set<number>()
  for (const part of text.split(',')) {
    const [range = '', stepText, extra] = part.split('/')
    if (extra !== undefined || range === '') throw new CronParseError(`malformed field "${text}"`)
    let step = 1
    if (stepText !== undefined) {
      if (!/^\d+$/.test(stepText) || Number(stepText) < 1) {
        throw new CronParseError(`bad step "${stepText}" in "${text}"`)
      }
      step = Number(stepText)
    }
    let lo: number
    let hi: number
    if (range === '*') {
      lo = min
      hi = max
    } else if (range.includes('-')) {
      const [a = '', b = '', more] = range.split('-')
      if (more !== undefined) throw new CronParseError(`malformed range "${range}"`)
      lo = parseValue(a, names, nameBase)
      hi = parseValue(b, names, nameBase)
    } else {
      lo = parseValue(range, names, nameBase)
      hi = stepText === undefined ? lo : max
    }
    if (lo > hi && lo <= max && hi >= min) {
      throw new CronParseError(`range "${range}" runs backwards; write it as two`)
    }
    if (lo < min || hi > max || lo > hi) {
      throw new CronParseError(`"${part}" is outside ${min}-${max}`)
    }
    for (let v = lo; v <= hi; v += step) values.add(v)
  }
  return values
}

/**
 * Reads a five-field cron expression. Throws a `CronParseError` for one it cannot read.
 *
 * @experimental
 */
export function parseCron(expr: string): CronSpec {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) {
    throw new CronParseError(`expected 5 fields, got ${fields.length} in "${expr}"`)
  }
  const [mi, h, dom, mo, dow] = fields as [string, string, string, string, string]
  const weekdays = parseField(dow, 0, 7, WEEKDAYS)
  if (weekdays.delete(7)) weekdays.add(0)
  return {
    minutes: parseField(mi, 0, 59),
    hours: parseField(h, 0, 23),
    daysOfMonth: parseField(dom, 1, 31),
    months: parseField(mo, 1, 12, MONTHS, 1),
    daysOfWeek: weekdays,
    domAny: dom === '*',
    dowAny: dow === '*',
  }
}

function dayMatches(spec: CronSpec, d: Date): boolean {
  const domHit = spec.daysOfMonth.has(d.getUTCDate())
  const dowHit = spec.daysOfWeek.has(d.getUTCDay())
  if (!spec.domAny && !spec.dowAny) return domHit || dowHit
  return domHit && dowHit
}

/** The first naive time strictly after `after` matching `spec`, or null. */
function nextNaive(spec: CronSpec, after: number): number | null {
  let t = Math.floor(after / MINUTE) * MINUTE + MINUTE
  const limit = after + SEARCH_YEARS * 366 * 24 * 60 * MINUTE
  while (t <= limit) {
    const d = new Date(t)
    if (!spec.months.has(d.getUTCMonth() + 1)) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1)
    } else if (!dayMatches(spec, d)) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate() + 1)
    } else if (!spec.hours.has(d.getUTCHours())) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours() + 1)
    } else if (!spec.minutes.has(d.getUTCMinutes())) {
      t += MINUTE
    } else {
      return t
    }
  }
  return null
}

/** The last naive time at or before `at` matching `spec`, or null. */
function prevNaive(spec: CronSpec, at: number): number | null {
  let t = Math.floor(at / MINUTE) * MINUTE
  const limit = t - SEARCH_YEARS * 366 * 24 * 60 * MINUTE
  while (t >= limit) {
    const d = new Date(t)
    if (!spec.months.has(d.getUTCMonth() + 1)) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) - MINUTE
    } else if (!dayMatches(spec, d)) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()) - MINUTE
    } else if (!spec.hours.has(d.getUTCHours())) {
      t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), d.getUTCHours()) - MINUTE
    } else if (!spec.minutes.has(d.getUTCMinutes())) {
      t -= MINUTE
    } else {
      return t
    }
  }
  return null
}

/** The instants a matching naive time is a slot at (see the header rule). */
function readings(spec: CronSpec, naive: number, tz: string | undefined): number[] {
  const all = instantsOf(naive, tz)
  return spec.hours.size === 1 ? all.slice(0, 1) : all
}

/** The first slot instant strictly after `after`, scanning naive times from `cursor`. */
function scanForward(spec: CronSpec, cursor: number, after: number, tz?: string): number | null {
  for (;;) {
    const naive = nextNaive(spec, cursor)
    if (naive === null) return null
    for (const t of readings(spec, naive, tz)) if (t > after) return t
    cursor = naive
  }
}

/** The last slot instant at or before `now`, scanning naive times down from `cursor`. */
function scanBack(spec: CronSpec, cursor: number, now: number, tz?: string): number | null {
  for (;;) {
    const naive = prevNaive(spec, cursor)
    if (naive === null) return null
    const hits = readings(spec, naive, tz).filter((t) => t <= now)
    if (hits.length > 0) return Math.max(...hits)
    cursor = naive - MINUTE
  }
}

/**
 * The first slot instant (epoch ms) strictly after `after` in zone `tz`
 * (machine zone when undefined), or null when there is none in the next eight years,
 * as for 31 February. Throws a `RangeError` for an unknown zone or a time that
 * is not valid.
 *
 * @experimental
 */
export function nextSlot(spec: CronSpec, after: number, tz?: string): number | null {
  assertInstant(after, 'after')
  const cursor = naiveOf(after, tz)
  const found = scanForward(spec, cursor, after, tz)
  if (found === null) return null
  // A fall back between `after` and the slot puts wall-clock readings after
  // `after` behind the cursor: rescan from earlier by the size of the jump.
  const drop = offsetOf(after, tz) - offsetOf(found, tz)
  return drop > 0 ? scanForward(spec, cursor - drop, after, tz) : found
}

/**
 * The last slot instant (epoch ms) at or before `now` in zone `tz` (machine
 * zone when undefined), or null when there is none within the search window.
 * Costs a handful of zone lookups however long ago that slot was. Throws a
 * `RangeError` for an unknown zone or a time that is not valid.
 *
 * @experimental
 */
export function prevSlot(spec: CronSpec, now: number, tz?: string): number | null {
  assertInstant(now, 'now')
  const cursor = naiveOf(now, tz)
  const found = scanBack(spec, cursor, now, tz)
  if (found === null) return null
  // A fall back between the slot and `now` leaves earlier-instant readings
  // ahead of the cursor in wall-clock space: also scan from later by the jump.
  const rise = offsetOf(found, tz) - offsetOf(now, tz)
  if (rise <= 0) return found
  const ahead = scanBack(spec, cursor + rise, now, tz)
  return ahead === null ? found : Math.max(found, ahead)
}
