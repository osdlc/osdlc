/** Value helpers every reader shares, so the validator and the emitters read values alike. */
import type { Spec } from './pack.ts'

const regexes = new Map<string, RegExp>()
/** A pack pattern compiled as every reader compiles it: `u` flag, cached by source. */
export function regex(source: string): RegExp {
  let r = regexes.get(source)
  if (!r) regexes.set(source, (r = new RegExp(source, 'u')))
  return r
}

const isObject = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === 'object' && !Array.isArray(v)

/**
 * A key's value, or undefined when absent. What every object has from `Object.prototype`, such as
 * `constructor`, is absent unless the value holds the key itself.
 */
export const read = (value: Record<string, unknown>, key: string): unknown =>
  key in Object.prototype && !Object.hasOwn(value, key) ? undefined : value[key]

/** JSON with object keys sorted, so equal values, as JSON Schema's `uniqueItems` reads them, match. */
export const canonical = (v: unknown): string =>
  JSON.stringify(v, (_, x: unknown) =>
    isObject(x)
      ? Object.fromEntries(
          Object.keys(x)
            .sort()
            .map((k) => [k, x[k]]),
        )
      : x,
  )

/** Whether two items of a list are equal: what `unique` forbids. */
export const hasRepeats = (v: unknown[]): boolean => new Set(v.map(canonical)).size !== v.length

/**
 * The constraints of a spec that fit the value's type, each failure reported to `fail`; a
 * value of another type passes, its mismatch reported once by the caller.
 */
export function constraints(
  s: Spec,
  v: unknown,
  fail: (message: string, rule: string) => void,
): void {
  if (typeof v === 'string') {
    const length = s.minLength !== undefined || s.maxLength !== undefined ? [...v].length : 0
    if (s.pattern !== undefined && !regex(s.pattern).test(v))
      fail(`must match ${s.pattern}`, 'pattern')
    if (s.minLength !== undefined && length < s.minLength)
      fail(`must be at least ${s.minLength} characters`, 'minLength')
    if (s.maxLength !== undefined && length > s.maxLength)
      fail(`must be at most ${s.maxLength} characters`, 'maxLength')
    if (s.format !== undefined && !FORMATS[s.format]?.(v)) fail(`must be a ${s.format}`, 'format')
  }
  if (typeof v === 'number') {
    if (s.minimum !== undefined && v < s.minimum) fail(`must be at least ${s.minimum}`, 'minimum')
    if (s.maximum !== undefined && v > s.maximum) fail(`must be at most ${s.maximum}`, 'maximum')
  }
  if (Array.isArray(v)) {
    if (s.minItems !== undefined && v.length < s.minItems)
      fail(`must have at least ${s.minItems} items`, 'minItems')
    if (s.maxItems !== undefined && v.length > s.maxItems)
      fail(`must have at most ${s.maxItems} items`, 'maxItems')
    if (s.unique && hasRepeats(v)) fail('must not repeat an item', 'unique')
  }
}

const DAYS = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31]

function isDate(v: string): boolean {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  if (!m) return false
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)
  return mo >= 1 && mo <= 12 && d >= 1 && d <= (mo === 2 && !leap ? 28 : DAYS[mo - 1]!)
}

/**
 * RFC 3986 with a scheme, as ajv-formats reads JSON Schema's `uri`: its regex
 * (http://jmrware.com/articles/2009/uri_regexp/URI_regex.html), copied so the two agree.
 */
const URI =
  /^(?:[a-z][a-z0-9+\-.]*:)(?:\/?\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:]|%[0-9a-f]{2})*@)?(?:\[(?:(?:(?:(?:[0-9a-f]{1,4}:){6}|::(?:[0-9a-f]{1,4}:){5}|(?:[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){4}|(?:(?:[0-9a-f]{1,4}:){0,1}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){3}|(?:(?:[0-9a-f]{1,4}:){0,2}[0-9a-f]{1,4})?::(?:[0-9a-f]{1,4}:){2}|(?:(?:[0-9a-f]{1,4}:){0,3}[0-9a-f]{1,4})?::[0-9a-f]{1,4}:|(?:(?:[0-9a-f]{1,4}:){0,4}[0-9a-f]{1,4})?::)(?:[0-9a-f]{1,4}:[0-9a-f]{1,4}|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?))|(?:(?:[0-9a-f]{1,4}:){0,5}[0-9a-f]{1,4})?::[0-9a-f]{1,4}|(?:(?:[0-9a-f]{1,4}:){0,6}[0-9a-f]{1,4})?::)|[Vv][0-9a-f]+\.[a-z0-9\-._~!$&'()*+,;=:]+)\]|(?:(?:25[0-5]|2[0-4]\d|[01]?\d\d?)\.){3}(?:25[0-5]|2[0-4]\d|[01]?\d\d?)|(?:[a-z0-9\-._~!$&'()*+,;=]|%[0-9a-f]{2})*)(?::\d*)?(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*|\/(?:(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)?|(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})+(?:\/(?:[a-z0-9\-._~!$&'()*+,;=:@]|%[0-9a-f]{2})*)*)(?:\?(?:[a-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?(?:#(?:[a-z0-9\-._~!$&'()*+,;=:@/?]|%[0-9a-f]{2})*)?$/i

/**
 * RFC 3339 and RFC 3986, as JSON Schema's `date`, `date-time` and `uri` formats read them,
 * except that `date-time` rejects a leap second (`23:59:60`). ajv-formats admits one, and an
 * offset with no `:` or no minutes (`+0100`, `+01`), which RFC 3339 does not. A prop whose readers
 * must all agree adds a `pattern` that rules these out.
 */
const FORMATS: Record<string, (v: string) => boolean> = {
  uri: (v) => URI.test(v),
  date: isDate,
  'date-time': (v) => {
    const m =
      /^(\d{4}-\d{2}-\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(\.\d+)?([Zz]|[+-](\d{2}):(\d{2}))$/.exec(v)
    return (
      m !== null &&
      isDate(m[1]!) &&
      Number(m[2]) < 24 &&
      Number(m[3]) < 60 &&
      Number(m[4]) < 60 &&
      (m[7] === undefined || (Number(m[7]) < 24 && Number(m[8]) < 60))
    )
  },
}
