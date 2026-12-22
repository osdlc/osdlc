/**
 * Dates as a note writes them. An edit keeps the form the value already had;
 * a new value takes the host's format, else `YYYY-MM-DD` for a date and local
 * time with no zone (`YYYY-MM-DDTHH:mm`) for a date and time.
 *
 * `DsDateTimeInput` works in ISO UTC. These helpers turn a stored string into
 * that instant and back, so its UTC output is never written unless the host
 * asks for it.
 *
 * A format is a pattern of `YYYY`, `MM`, `DD`, `HH`, `mm` and `ss`. A pattern
 * ending in `Z` is written in UTC; one ending in a fixed offset such as
 * `+02:00` is written at that offset; any other is local time in the zone.
 *
 * @experimental
 */

import { daysInMonth, fromZoned, offsetAt } from './zoned/wallClock'

export interface DsPropertyDateFormats {
  /** Pattern for a new date, e.g. `YYYY-MM-DD`. */
  date?: string
  /** Pattern for a new date and time, e.g. `YYYY-MM-DD HH:mm`. */
  datetime?: string
}

export const PROPERTY_DATE_FALLBACK = 'YYYY-MM-DD'
export const PROPERTY_DATETIME_FALLBACK = 'YYYY-MM-DDTHH:mm'

const STORED =
  /^(\d{4})-(\d{2})-(\d{2})([T ])(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/
const OFFSET = /([+-])(\d{2}):?(\d{2})$/

interface Parts {
  y: number
  mo: number
  d: number
  h: number
  mi: number
  s: number
}

/** The pattern a stored date and time is written in, or null when it is not one. */
export function propertyDateTimePattern(stored: string): string | null {
  const m = STORED.exec(stored.trim())
  if (!m) return null
  return `YYYY-MM-DD${m[4]}HH:mm${m[7] !== undefined ? ':ss' : ''}${m[8] ?? ''}`
}

/** The wall-clock parts of `instant` in an IANA zone. */
function zoneParts(instant: Date, timezone: string): Parts {
  const f = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  })
  const get = (t: string) => Number(f.formatToParts(instant).find((p) => p.type === t)?.value)
  return {
    y: get('year'),
    mo: get('month'),
    d: get('day'),
    h: get('hour'),
    mi: get('minute'),
    s: get('second'),
  }
}

const utcParts = (t: Date): Parts => ({
  y: t.getUTCFullYear(),
  mo: t.getUTCMonth() + 1,
  d: t.getUTCDate(),
  h: t.getUTCHours(),
  mi: t.getUTCMinutes(),
  s: t.getUTCSeconds(),
})

const pad = (n: number, w = 2) => String(n).padStart(w, '0')

function fill(pattern: string, p: Parts): string {
  return pattern
    .replace('YYYY', pad(p.y, 4))
    .replace('MM', pad(p.mo))
    .replace('DD', pad(p.d))
    .replace('HH', pad(p.h))
    .replace('mm', pad(p.mi))
    .replace('ss', pad(p.s))
}

/** Write the ISO instant `iso` in `pattern`, reading local time in `timezone`. */
export function formatPropertyDateTime(iso: string, timezone: string, pattern: string): string {
  const t = new Date(iso)
  if (Number.isNaN(t.getTime())) return iso
  if (pattern.endsWith('Z')) return fill(pattern, utcParts(t))
  const off = OFFSET.exec(pattern)
  if (off && /[Hm]/.test(pattern.slice(0, off.index))) {
    const mins = (off[1] === '-' ? -1 : 1) * (Number(off[2]) * 60 + Number(off[3]))
    return fill(pattern, utcParts(new Date(t.getTime() + mins * 60_000)))
  }
  return fill(pattern, zoneParts(t, timezone))
}

/** A stored date and time as an ISO UTC instant; a value with no zone is read in `timezone`. */
export function propertyDateTimeToIso(stored: string, timezone: string): string | null {
  const m = STORED.exec(stored.trim())
  if (!m) return null
  const [y, mo, d, h, mi, s] = [m[1], m[2], m[3], m[5], m[6], m[7] ?? '0'].map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ]
  // Range-checked: `Date.UTC` rolls overflow forward, so `2026-02-30` would
  // read as March 2 and be written back over the note's text.
  if (mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo) || h > 23 || mi > 59 || s > 59)
    return null
  const asUtc = Date.UTC(y, mo - 1, d, h, mi, s)
  const zone = m[8]
  if (zone === 'Z') return new Date(asUtc).toISOString()
  if (zone) {
    const off = OFFSET.exec(zone)!
    const mins = (off[1] === '-' ? -1 : 1) * (Number(off[2]) * 60 + Number(off[3]))
    return new Date(asUtc - mins * 60_000).toISOString()
  }
  const instant = fromZoned(
    { year: y, month: mo, day: d, hour: h, minute: mi, second: s },
    timezone,
  )
  if (instant.getTime() + offsetAt(instant, timezone) === asUtc) return instant.toISOString()
  // A wall clock the spring-forward gap skips names no instant. Read it with
  // the offset in force before the change, so 02:30 moves forward to 03:30
  // rather than back to 01:30. Clocks jump forward, so that offset is the
  // smaller of the two either side of the gap.
  const before = Math.min(
    offsetAt(new Date(asUtc - 86_400_000), timezone),
    offsetAt(new Date(asUtc + 86_400_000), timezone),
  )
  return new Date(asUtc - before).toISOString()
}

/** A picked day (`YYYY-MM-DD`) in `pattern`. */
export function formatPropertyDate(day: string, pattern: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day)
  if (!m) return day
  return pattern.replace('YYYY', m[1]!).replace('MM', m[2]!).replace('DD', m[3]!)
}
