/**
 * The JSONL writer with the redactor in front of it: what a writer of free
 * text (a prompt, a tool's output, an error message) calls in place of
 * `appendJsonl`.
 */

import { resolve } from 'node:path'

import { LogEnvelopeSchema } from './envelope.ts'
import { FAILED_CLOSED, mergeRedactions, type Redactions, type Redactor } from './redactor.ts'
import { appendJsonl, type AppendOptions } from './writer.ts'

/**
 * The log envelope's top-level keys. {@link appendRedactedJsonl} writes them without
 * `redactJson`'s secret-key blanking, but a string value still passes `redact`.
 */
const ENVELOPE_KEYS: ReadonlySet<string> = new Set(Object.keys(LogEnvelopeSchema.shape))

/** With `null`, the value types that keep an envelope key out of `redactJson`. */
const KEPT_TYPES: ReadonlySet<string> = new Set(['string', 'number', 'boolean'])

/**
 * A line JSON would write as its own fields: a plain object or class instance, not an array,
 * a value with a `toJSON` or one of {@link CONVERTED}.
 */
function isFieldRecord(v: unknown): v is Record<string, unknown> {
  if (v === null || typeof v !== 'object' || Array.isArray(v)) return false
  if (typeof (v as { toJSON?: unknown }).toJSON === 'function') return false
  return !CONVERTED.some((type) => v instanceof type)
}

/** Types that {@link Redactor.redactJson} converts before walking, so a line holding one is redacted whole. */
const CONVERTED = [Map, Set, Error, Date, String, Number, Boolean, BigInt]

/**
 * Redact `line` with `redactor`, then append it to `path` as one JSON line,
 * as `appendJsonl` does. The envelope's own top-level keys (ids and
 * structure) are written first, as they are, when they hold a string,
 * number, boolean or null; a string passes {@link Redactor.redact}, which
 * leaves an id as it is, so the `session` id is not blanked as a
 * secret-named key would be. Every other key and its value pass
 * {@link Redactor.redactJson}. If that call fails as a whole (a getter on the
 * line, or a getter or `toJSON` inside one of its fields, throws), the line
 * keeps the envelope keys alone and the result counts `redactor-error`. If
 * the secret rules cannot load, each string it would have read becomes
 * `[REDACTED:redactor-error]`, the envelope's included. A `line` that is an
 * array, a `Map`, an `Error` or has a `toJSON` is redacted whole, as
 * {@link Redactor.redactJson} converts it, and is that marker alone when this
 * fails. Returns what was replaced, by rule, so the caller can count or report
 * it; the matched text is never returned.
 *
 * Lines reach a file in the order of the calls in this process, even when
 * the calls are not awaited one by one: redaction takes longer for some
 * lines than others, so each call redacts at once but waits for the calls
 * before it to the same path to write first.
 *
 * @throws The file system's error when the directory or file cannot be created
 * or written. The redactor itself never throws.
 */
export async function appendRedactedJsonl(
  path: string,
  line: unknown,
  redactor: Redactor,
  options: AppendOptions = {},
): Promise<Redactions> {
  const redacted = redactLine(line, redactor)
  const key = resolve(path)
  const write = (pending.get(key) ?? Promise.resolve()).then(async () => {
    const { out, redactions } = await redacted
    appendJsonl(path, out, options)
    return redactions
  })
  // The next call waits for this write, whether it succeeds or throws.
  const settled = write.then(
    () => undefined,
    () => undefined,
  )
  pending.set(key, settled)
  void settled.then(() => {
    if (pending.get(key) === settled) pending.delete(key)
  })
  return write
}

/** The last write queued for each resolved path, so lines land in call order. */
const pending = new Map<string, Promise<void>>()

/** {@link redactFields}, failing closed when `line` cannot be read at all (a getter named `toJSON` or a proxy throws). */
async function redactLine(
  line: unknown,
  redactor: Redactor,
): Promise<{ out: unknown; redactions: Redactions }> {
  try {
    return await redactFields(line, redactor)
  } catch {
    return { out: FAILED_CLOSED, redactions: { 'redactor-error': 1 } }
  }
}

/** `line` redacted for {@link appendRedactedJsonl}: what to write, and what was replaced. */
async function redactFields(
  line: unknown,
  redactor: Redactor,
): Promise<{ out: unknown; redactions: Redactions }> {
  if (!isFieldRecord(line)) {
    const { value, redactions } = await redactor.redactJson(line)
    return { out: value, redactions }
  }
  // The envelope's keys first, then the redacted rest, in the line's own order within each.
  const envelope: [string, unknown][] = []
  const rest: [string, unknown][] = []
  let unreadable = false
  for (const key of Object.keys(line)) {
    let value: unknown
    try {
      value = line[key]
    } catch {
      // A getter that throws fails the rest of the line, as one deeper in it fails `redactJson`.
      unreadable = true
      continue
    }
    const kept = ENVELOPE_KEYS.has(key) && (value === null || KEPT_TYPES.has(typeof value))
    ;(kept ? envelope : rest).push([key, value])
  }
  const redactions: Redactions = {}
  // Free text put in an envelope field (`subject`, `kind`) still passes the text filter.
  for (const entry of envelope) {
    if (typeof entry[1] !== 'string') continue
    const r = await redactor.redact(entry[1])
    mergeRedactions(redactions, r.redactions)
    entry[1] = r.text
  }
  if (unreadable) {
    mergeRedactions(redactions, { 'redactor-error': 1 })
    return { out: Object.fromEntries(envelope), redactions }
  }
  const { value, redactions: restRedactions } = await redactor.redactJson(Object.fromEntries(rest))
  mergeRedactions(redactions, restRedactions)
  // A failed pass returns the fail-closed string, not an object: the line then keeps the envelope alone.
  const fields = value !== null && typeof value === 'object' ? value : {}
  return { out: { ...Object.fromEntries(envelope), ...fields }, redactions }
}
