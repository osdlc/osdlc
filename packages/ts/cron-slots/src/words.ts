/**
 * words — a cron expression in plain words.
 *
 * Words exactly four shapes and returns anything else unchanged, so the text
 * never claims more than the expression says:
 *
 *   - a step in the minute field alone, one that divides 60
 *                           "Every n minutes" ("Every minute" for n = 1)
 *   - `M H * * *`           "Every day at HH:MM"
 *   - `M H * * <weekdays>`  "Every weekday at 09:00", "Every Monday at 09:00",
 *                           "Every Monday, Wednesday and Friday at 09:00"
 *   - `M H D * *`           "On day D of every month at HH:MM"
 *
 * `M`, `H` and `D` are single numbers; `<weekdays>` is a list and/or range of
 * numbers (0-7, 0 and 7 are Sunday) or three-letter names, no steps and no
 * wrapping ranges. Steps in the hour, lists of hours, month fields and
 * `L`/`W` forms are not worded. The zone is not part of the words.
 */

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']
const DAY_ABBREVIATIONS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat']

/** A plain decimal number within `[min, max]`, else null. */
function intIn(field: string, min: number, max: number): number | null {
  if (!/^\d{1,2}$/.test(field)) return null
  const n = Number(field)
  return n >= min && n <= max ? n : null
}

/** One weekday token as 0-7 (7 is Sunday too), else null. */
function weekday(token: string): number | null {
  const named = DAY_ABBREVIATIONS.indexOf(token.toLowerCase())
  return named !== -1 ? named : intIn(token, 0, 7)
}

/** The weekdays a list/range field names, Monday first and distinct; null when it is not a plain list/range. */
function weekdaySet(field: string): number[] | null {
  const days = new Set<number>()
  for (const part of field.split(',')) {
    const bounds = part.split('-')
    if (bounds.length > 2) return null
    const from = weekday(bounds[0]!)
    const to = bounds.length === 2 ? weekday(bounds[1]!) : from
    if (from === null || to === null || to < from) return null
    for (let d = from; d <= to; d++) days.add(d % 7)
  }
  // Monday first, so a weekend reads "Saturday and Sunday".
  return [...days].sort((x, y) => ((x + 6) % 7) - ((y + 6) % 7))
}

const clock = (hour: number, minute: number): string =>
  `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`

function joinDays(days: readonly number[]): string {
  const names = days.map((d) => DAY_NAMES[d]!)
  return names.length === 1
    ? names[0]!
    : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]!}`
}

/**
 * `expr` in plain English, or `expr` itself when it is not one of the shapes above.
 *
 * @experimental
 */
export function describeCron(expr: string): string {
  const fields = expr.trim().split(/\s+/)
  if (fields.length !== 5) return expr
  const [minute, hour, dom, month, dow] = fields as [string, string, string, string, string]

  const step = /^\*\/(\d{1,2})$/.exec(minute)
  if (step !== null && hour === '*' && dom === '*' && month === '*' && dow === '*') {
    const n = Number(step[1])
    // `*/45` runs at :00 and :45, so only a step that divides the hour is even.
    if (n < 1 || n > 59 || 60 % n !== 0) return expr
    return n === 1 ? 'Every minute' : `Every ${n} minutes`
  }

  const m = intIn(minute, 0, 59)
  const h = intIn(hour, 0, 23)
  if (m === null || h === null || month !== '*') return expr
  const at = clock(h, m)

  if (dom === '*' && dow === '*') return `Every day at ${at}`
  if (dom === '*') {
    const days = weekdaySet(dow)
    if (days === null) return expr
    if (days.length === 5 && days.every((d) => d >= 1 && d <= 5)) return `Every weekday at ${at}`
    return `Every ${joinDays(days)} at ${at}`
  }
  const day = intIn(dom, 1, 31)
  if (dow === '*' && day !== null) return `On day ${day} of every month at ${at}`
  return expr
}
