/**
 * Unit parsing for the quick-entry number fields: typed text in, one canonical
 * number out.
 *
 * The model stores one unit per quantity — grams for mass, metres for
 * distance, seconds for duration, a plain number for counts and RPE. The
 * person types whatever they think in. These two functions are the whole
 * conversion: `parseQuantity` reads text into the canonical unit,
 * `displayQuantity` puts a canonical number back into the unit on screen.
 *
 * Suffixes are looked up PER canonical unit, so the collisions resolve
 * themselves: `m` is metres for a distance and minutes for a duration, `k` is
 * kilometres for a distance and nothing at all for a mass. There is no shared
 * suffix table to disagree with itself.
 *
 * Layer utils are auto-imported through the shell > app-frame > ui chain, so
 * these names are unprefixed.
 */

/** What the model stores. `count` and `rpe` are already canonical numbers. */
export type CanonicalUnit = 'grams' | 'metres' | 'seconds' | 'count' | 'rpe'

/**
 * Accepted suffixes per canonical unit, each mapping to its factor in that
 * canonical unit. Also the list a story or a doc quotes, so it stays one
 * table rather than a table plus a prose copy of it.
 *
 * The same table lives in
 * `solutions/determined/crates/determined-fitness/src/capture/fixtures/quantities.json`,
 * which the capture grammar reads. The two are asserted equal in
 * `parseQuantity.test.ts` rather than imported from one another: this is a
 * design-system package, it must not reach into a crate's source tree, and
 * Vite would refuse the path in dev. Edit one, the other's test fails
 * (D-0035 §2).
 */
export const QUANTITY_UNITS: Record<CanonicalUnit, Record<string, number>> = {
  grams: {
    g: 1,
    gram: 1,
    grams: 1,
    kg: 1000,
    kgs: 1000,
    kilo: 1000,
    kilos: 1000,
    kilogram: 1000,
    kilograms: 1000,
    lb: 453.59237,
    lbs: 453.59237,
    pound: 453.59237,
    pounds: 453.59237,
    oz: 28.349523125,
    ounce: 28.349523125,
    ounces: 28.349523125,
  },
  metres: {
    m: 1,
    metre: 1,
    metres: 1,
    meter: 1,
    meters: 1,
    cm: 0.01,
    km: 1000,
    k: 1000,
    kilometre: 1000,
    kilometres: 1000,
    kilometer: 1000,
    kilometers: 1000,
    mi: 1609.344,
    mile: 1609.344,
    miles: 1609.344,
    ft: 0.3048,
    feet: 0.3048,
    yd: 0.9144,
    yard: 0.9144,
    yards: 0.9144,
  },
  seconds: {
    s: 1,
    sec: 1,
    secs: 1,
    second: 1,
    seconds: 1,
    m: 60,
    min: 60,
    mins: 60,
    minute: 60,
    minutes: 60,
    h: 3600,
    hr: 3600,
    hrs: 3600,
    hour: 3600,
    hours: 3600,
  },
  count: { rep: 1, reps: 1, x: 1 },
  rpe: {},
}

/** Decimal places the canonical value is rounded to. */
export const CANONICAL_PRECISION: Record<CanonicalUnit, number> = {
  grams: 0,
  metres: 0,
  seconds: 0,
  count: 0,
  rpe: 1,
}

/** `1:02:30` and `2:30`. Only a duration reads this shape. */
const CLOCK = /^(\d{1,3}):([0-5]?\d)(?::([0-5]?\d))?$/
/** `60kg`, `2.5`, `-1.5lb`. The suffix may be empty. */
const NUMBER_WITH_SUFFIX = /^([+-]?(?:\d+\.?\d*|\.\d+))\s*([a-z]*)$/
/**
 * `1,200g` and `1,234,567.5`: the only place a comma is allowed. Anything
 * else — a decimal comma (`2,5`), a short group (`12,3,4`) — is not read
 * as a number, because stripping the comma would make `2,5kg` 25 kg.
 */
const GROUPED_NUMBER = /^[+-]?\d{1,3}(?:,\d{3})+(?:\.\d*)?\s*[a-z]*$/

function roundTo(value: number, places: number): number {
  const scale = 10 ** places
  return Math.round(value * scale) / scale
}

/**
 * The factor `suffix` has in `canonical`, or `undefined` when the table does
 * not accept the spelling.
 *
 * The own-property check is the whole point: the suffix is text a person
 * typed, and a plain `[suffix]` read finds `Object.prototype` names too, so
 * `5constructor` would come back as `NaN` instead of null.
 */
function factor(canonical: CanonicalUnit, suffix: string): number | undefined {
  const spellings = QUANTITY_UNITS[canonical]
  return Object.hasOwn(spellings, suffix) ? spellings[suffix] : undefined
}

/**
 * Read `text` into `canonical`.
 *
 * A typed suffix wins. With no suffix the number is read in `displayUnit` —
 * the unit the field is showing. With no `displayUnit`, or one the table does
 * not list for `canonical`, it is already canonical.
 *
 * `2:30` is 150 seconds and `1:02:30` is 3750; the clock shape is a duration
 * only, and returns `null` for any other canonical unit.
 *
 * Returns `null` when the text is not a quantity (a comma is accepted only
 * as a thousands group) or the person typed a suffix this canonical unit does
 * not accept. Blank text is `null`, not zero: an empty
 * field means "unset", and a caller that wants zero can say so.
 */
export function parseQuantity(
  text: string,
  canonical: CanonicalUnit,
  displayUnit = '',
): number | null {
  const lowered = text.trim().toLowerCase()
  if (lowered.includes(',') && !GROUPED_NUMBER.test(lowered)) return null
  const cleaned = lowered.replaceAll(',', '')
  if (!cleaned) return null

  const clock = CLOCK.exec(cleaned)
  if (clock) {
    if (canonical !== 'seconds') return null
    const [, first, second, third] = clock
    const seconds = third
      ? Number(first) * 3600 + Number(second) * 60 + Number(third)
      : Number(first) * 60 + Number(second)
    return seconds
  }

  const match = NUMBER_WITH_SUFFIX.exec(cleaned)
  if (!match) return null
  const [, digits, typedSuffix] = match
  const value = Number(digits)
  if (!Number.isFinite(value)) return null

  // A display unit the table does not know is the canonical unit under another
  // name, as `displayQuantity` treats it: a count shown in `cm` or `s`.
  const display = displayUnit.trim().toLowerCase()
  const displayKnown = !display || factor(canonical, display) !== undefined
  const suffix = typedSuffix || (displayKnown ? display : '')
  if (!suffix || (!displayKnown && suffix === display))
    return roundTo(value, CANONICAL_PRECISION[canonical])

  const scale = factor(canonical, suffix)
  if (scale === undefined) return null
  return roundTo(value * scale, CANONICAL_PRECISION[canonical])
}

/**
 * Put a canonical number back into `displayUnit` — the inverse of
 * `parseQuantity`, and what a field shows.
 *
 * An empty or unrecognised `displayUnit` returns the value unchanged, so a
 * count or an RPE needs no unit at all. Rounded to three places, which is
 * finer than any unit on screen (a thousandth of a pound is half a gram) and
 * keeps both binary-float noise and the canonical rounding out of the field:
 * 61235 g is 135 lb, not 135.0001 lb.
 */
export function displayQuantity(value: number, canonical: CanonicalUnit, displayUnit = ''): number {
  const suffix = displayUnit.trim().toLowerCase()
  if (!suffix) return value
  const scale = factor(canonical, suffix)
  if (scale === undefined) return value
  return roundTo(value / scale, 3)
}
