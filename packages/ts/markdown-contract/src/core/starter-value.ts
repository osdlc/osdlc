/**
 * Starter values for `Contract.scaffold`: a value a Zod schema accepts, worked out from the
 * schema's definition.
 *
 * Zod is a peer dependency that `./core` imports as types only, so this reads
 * `_zod.def`, as `content.ts` does for hints. A schema it cannot see into, such as a
 * `.refine()`, gets a value that may not pass; validation then reports it.
 */
/** The text written where the contract does not say what to write. */
export const TODO = 'TODO'

/** The parts of a Zod schema read here. */
interface ZodNode {
  safeParse(value: unknown): { success: boolean; error?: { issues: { path: PropertyKey[] }[] } }
  _zod: {
    def: {
      type: string
      innerType?: ZodNode
      in?: ZodNode
      getter?: () => ZodNode
      shape?: Record<string, ZodNode>
      element?: ZodNode
      items?: ZodNode[]
      options?: ZodNode[]
      left?: ZodNode
      right?: ZodNode
      entries?: Record<string, string | number>
      values?: unknown[]
      format?: string
      checks?: { _zod: { def: ZodCheck } }[]
    }
  }
}

/** The parts of a Zod check read here, such as the one `.min(3)` adds. */
interface ZodCheck {
  check: string
  /** `greater_than` and `less_than`: the bound. */
  value?: number
  /** `min_length`: the fewest characters or elements. */
  minimum?: number
  /** `length_equals`: the exact number. */
  length?: number
  /** `string_format`: the format, when `z.string().email()` adds it as a check. */
  format?: string
}

/** The checks added to `schema`, in order. */
function checksOf(schema: ZodNode): ZodCheck[] {
  return (schema._zod.def.checks ?? []).map((c) => c._zod.def)
}

/** One value of each string format a YAML contract can name. */
const FORMAT_VALUES: Record<string, string> = {
  email: 'name@example.com',
  url: 'https://example.com',
  uuid: '00000000-0000-0000-0000-000000000000',
  hostname: 'example.com',
  datetime: '1970-01-01T00:00:00Z',
  date: '1970-01-01',
  time: '00:00:00',
  duration: 'PT0S',
  ipv4: '0.0.0.0',
  ipv6: '::',
  cidrv4: '0.0.0.0/0',
  cidrv6: '::/0',
  nanoid: '000000000000000000000',
  cuid: 'c00000000',
  cuid2: 'a0',
  ulid: '00000000000000000000000000',
  base64: '',
  emoji: '📝',
  e164: '+10000000000',
}

/** The most items, rows or sections written for one minimum, so an absurd one cannot run away. */
const MAX_REPEAT = 1000

/** How far down a schema is followed. Only a `z.lazy` that contains itself goes deeper. */
const MAX_NESTING = 32

/** How many of a thing to write for a declared minimum. */
export function repeatCount(min: number | undefined): number {
  const n = Math.ceil(min ?? 0)
  return n > 0 ? Math.min(n, MAX_REPEAT) : 0
}

/** Whether `schema` accepts `value`. */
function accepts(schema: ZodNode, value: unknown): boolean {
  return schema.safeParse(value).success
}

/** Whether a document with no frontmatter, which validation reads as `{}`, already passes. */
export function acceptsNoFrontmatter(schema: unknown): boolean {
  return accepts(schema as ZodNode, {})
}

/** The fields an object schema reports when it is given none, in declared order. */
function requiredFields(schema: ZodNode): [string, ZodNode][] {
  const issues = schema.safeParse({}).error?.issues ?? []
  const missing = new Set(issues.map((issue) => issue.path[0]))
  return Object.entries(schema._zod.def.shape ?? {}).filter(([key]) => missing.has(key))
}

/** The first candidate `schema` accepts, else `fallback`. */
function firstAccepted<T>(schema: ZodNode, candidates: T[], fallback: T): T {
  return candidates.find((c) => accepts(schema, c)) ?? fallback
}

/**
 * A starter value for a frontmatter schema, as plain data. An object holds only the keys it
 * cannot do without.
 */
export function starterValue(schema: unknown): unknown {
  return valueOf(schema as ZodNode, 0)
}

/**
 * Starter text for a table cell or list item: the first of `preferred` that `schema` accepts,
 * else the text of its starter value, else {@link TODO}.
 */
export function starterText(schema: unknown, preferred: string[]): string {
  const value = starterValue(schema)
  const text = value === null || typeof value === 'object' ? '' : String(value)
  return firstAccepted(schema as ZodNode, [...preferred, text], TODO)
}

function valueOf(schema: ZodNode, nesting: number): unknown {
  if (nesting > MAX_NESTING) return null
  const { def } = schema._zod
  const inner = (node: ZodNode): unknown => valueOf(node, nesting + 1)
  switch (def.type) {
    case 'string':
      return stringValue(schema)
    case 'number':
      return numberValue(schema)
    case 'boolean':
      return false
    case 'date': // A date in frontmatter is a string, which only `z.coerce.date()` takes.
      return FORMAT_VALUES['date']
    case 'enum':
      return Object.values(def.entries ?? {})[0]
    case 'literal':
      return def.values?.[0]
    case 'nullable':
      return null
    case 'object':
      return Object.fromEntries(requiredFields(schema).map(([key, field]) => [key, inner(field)]))
    case 'record':
      return {}
    case 'array': {
      const length = repeatCount(
        Math.max(0, ...checksOf(schema).map((c) => c.minimum ?? c.length ?? 0)),
      )
      if (length === 0 || !def.element) return []
      const item = inner(def.element)
      return Array.from({ length }, () => item)
    }
    case 'tuple':
      return (def.items ?? []).map(inner)
    case 'union': {
      const values = (def.options ?? []).map((option) => ({ option, value: inner(option) }))
      return (values.find((v) => accepts(v.option, v.value)) ?? values[0])?.value
    }
    case 'intersection':
      return intersectionValue(def.left && inner(def.left), def.right && inner(def.right))
    case 'pipe':
      return def.in && inner(def.in)
    case 'lazy':
      return def.getter && inner(def.getter())
    default:
      // `default`, `optional`, `readonly`, `catch` and the like wrap another schema.
      return def.innerType ? inner(def.innerType) : null
  }
}

/** The empty string where it passes, else a value of the schema's format, else {@link TODO}. */
function stringValue(schema: ZodNode): string {
  const formats = [schema._zod.def.format, ...checksOf(schema).map((c) => c.format)]
  const values = formats.flatMap((f) =>
    f !== undefined && Object.hasOwn(FORMAT_VALUES, f) ? [FORMAT_VALUES[f]!] : [],
  )
  return firstAccepted(schema, ['', ...values, TODO], TODO)
}

/** 0 where it passes, else a number at or next to a bound, or between two. */
function numberValue(schema: ZodNode): number {
  const bounds = checksOf(schema).flatMap((c) => (typeof c.value === 'number' ? [c.value] : []))
  const near = bounds.flatMap((b) => [b, Math.ceil(b), Math.floor(b)])
  // YAML has no exclusive bounds, so the rest is for schemas written in code.
  const beside = bounds.flatMap((b) => [Math.floor(b) + 1, Math.ceil(b) - 1])
  const middle = (Math.min(...bounds) + Math.max(...bounds)) / 2
  return firstAccepted(schema, [0, ...near, ...beside, middle], 0)
}

/** Two objects as one, else the left value. */
function intersectionValue(left: unknown, right: unknown): unknown {
  const isObject = (v: unknown): v is object => typeof v === 'object' && v !== null
  return isObject(left) && isObject(right) ? { ...left, ...right } : left
}
