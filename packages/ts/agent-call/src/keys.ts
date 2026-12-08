import type { AgentResult } from './run.js'
import type { AgentCallSpec } from './spec.js'

/**
 * Splits a list of API keys held in one value, such as a CI secret set to
 * `work-key,personal-key`: commas and ASCII whitespace (space, tab, line
 * feed, vertical tab, form feed, carriage return) separate keys, and empty
 * entries are dropped. Other characters, a byte-order mark or a no-break
 * space among them, stay part of the key. A single key, with or without
 * stray whitespace around it, gives a list of one. `undefined`, `null` and a
 * value with no key give `[]`.
 *
 * An API key never holds a comma or whitespace, so the split cannot cut one.
 *
 * @experimental
 */
export function parseKeyList(value: string | null | undefined): string[] {
  if (value === undefined || value === null) return []
  return value.split(/[,\t\n\v\f\r ]+/).filter((key) => key !== '')
}

/**
 * Why a key was retired: `auth` (rejected) or `quota` (out of credit). Only
 * these two retire a key; see {@link KeyRing}.
 *
 * @experimental
 */
export type RetireCause = 'auth' | 'quota'

/**
 * A key the ring stopped using. `position` counts from 1, in the order the
 * keys were given, so a warning can name the key without showing it.
 *
 * @experimental
 */
export interface RetiredKey {
  position: number
  cause: RetireCause
}

/**
 * API keys for one environment variable, in priority order, and which of them
 * still work.
 *
 * A key is retired when a run with it fails for `auth` or `quota` (see
 * `FailureCause`): it will fail the same way on every later run, so the ring
 * never offers it again. A rate limit, a timeout or any other failure does not
 * retire a key, since the next run may succeed with the same key.
 *
 * Keep one ring for as long as the keys are the same, such as one process's
 * life, and pass it to each {@link callWithKeys}: a key found dead on the first
 * call is not tried on the second.
 *
 * @experimental
 */
export class KeyRing {
  /** The environment variable each key is passed in, such as `ANTHROPIC_API_KEY`. */
  readonly variable: string
  readonly #keys: readonly string[]
  readonly #retired = new Map<number, RetireCause>()

  constructor(variable: string, keys: readonly string[]) {
    this.variable = variable
    this.#keys = [...keys]
  }

  /** How many keys the ring holds, retired ones included. */
  get size(): number {
    return this.#keys.length
  }

  /** The first key not retired, with its position, or `null` when every key is retired. */
  current(): { position: number; key: string } | null {
    for (let i = 0; i < this.#keys.length; i++) {
      if (!this.#retired.has(i + 1)) return { position: i + 1, key: this.#keys[i]! }
    }
    return null
  }

  /**
   * Stops offering the key at `position`. Retiring a key twice keeps the first
   * cause, and a position the ring does not hold is ignored.
   */
  retire(position: number, cause: RetireCause): void {
    if (!Number.isInteger(position) || position < 1 || position > this.#keys.length) return
    if (!this.#retired.has(position)) this.#retired.set(position, cause)
  }

  /** The retired keys, by position. */
  retired(): RetiredKey[] {
    return [...this.#retired]
      .sort(([a], [b]) => a - b)
      .map(([position, cause]) => ({ position, cause }))
  }
}

/**
 * What {@link callWithKeys} did.
 *
 * @experimental
 */
export interface KeyedCall {
  /**
   * The last run's result. `undefined` when nothing ran because every key in
   * the ring was already retired.
   */
  result: AgentResult | undefined
  /** The position of the key the last run used; `null` when nothing ran. */
  position: number | null
  /** The keys this call retired, in the order it tried them. */
  passedOver: RetiredKey[]
  /** Every key in the ring is now retired: later calls will run nothing. */
  exhausted: boolean
}

/** The cause on a failed result that retires its key, if any. */
function retireCause(result: AgentResult): RetireCause | undefined {
  const kind = result.error?.cause?.kind
  return kind === 'auth' || kind === 'quota' ? kind : undefined
}

/**
 * Runs `call` with the ring's first working key set in `spec.env` under
 * `ring.variable`. When the run fails for `auth` or `quota`, retires that key
 * and runs again with the next one; any other result, success or failure, is
 * returned as it is. Each run gets the spec's own `env` plus the key, which
 * wins over an inherited value of the same name.
 *
 * `call` is usually `(s) => callAgent(adapter, s)`. A rejection from it is not
 * caught.
 *
 * A ring with no keys runs nothing and returns `exhausted: true`; a host with
 * no key to give should call the agent directly, so the CLI falls back to its
 * own login.
 *
 * @experimental
 */
export async function callWithKeys(
  ring: KeyRing,
  spec: AgentCallSpec,
  call: (spec: AgentCallSpec) => Promise<AgentResult>,
): Promise<KeyedCall> {
  const passedOver: RetiredKey[] = []
  let result: AgentResult | undefined
  let position: number | null = null
  for (let next = ring.current(); next !== null; next = ring.current()) {
    position = next.position
    result = await call({ ...spec, env: { ...spec.env, [ring.variable]: next.key } })
    const cause = retireCause(result)
    if (cause === undefined) break
    ring.retire(next.position, cause)
    passedOver.push({ position: next.position, cause })
  }
  return { result, position, passedOver, exhausted: ring.current() === null }
}
