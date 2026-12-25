/**
 * The log redactor: a deterministic, always-on filter for text and parsed JSON
 * before a log writer puts it on disk. `appendJsonl` takes any value, so write
 * free text through `appendRedactedJsonl`, or redact it first. The passes, the
 * merge rule, failing closed and the accepted limits are recorded in decision
 * D-09 ("The redactor lives here") in the package's repository.
 */

import { redactPatternProblem } from './redact-pattern.ts'

/**
 * Text that has passed {@link Redactor.redact}. Only the redactor mints it, so
 * a field typed `Redacted` refuses a plain string at compile time.
 */
export type Redacted = string & { readonly __brand: 'Redacted' }

/**
 * How many matches each rule replaced, by rule id: a secretlint rule id
 * without its `@secretlint/secretlint-rule-` prefix, a built-in rule id (the
 * README lists them), `env:<NAME>` for an environment value, `custom:<id>` for
 * an extra pattern, or `redactor-error` when a pass failed and the whole text
 * was replaced.
 */
export type Redactions = Record<string, number>

/** `[start, end)` over the original text, with the id of the rule that matched. */
export type RedactionRange = readonly [start: number, end: number, rule: string]

/** What {@link createRedactor} scrubs beyond its built-in rules. */
export interface RedactorOptions {
  /** Environment whose secret-named values are scrubbed. Default `process.env`. */
  env?: Record<string, string | undefined>
  /** Extra env var NAMES whose values are scrubbed, whatever they are called. */
  envNames?: string[]
  /**
   * Extra patterns (JS regex source); reported as `custom:<id>`. Obviously
   * catastrophic shapes (a group holding an unbounded quantifier that is itself
   * repeated, such as `(x+)+`) are rejected at creation; see
   * {@link redactPatternProblem}. That is a heuristic, not a proof: a pattern
   * can still backtrack badly, so keep custom patterns simple and bounded.
   */
  extraPatterns?: { id: string; regex: string }[]
  /** Replaces secretlint, for a test that must reach the fail-closed path. */
  lint?: (text: string) => Promise<readonly RedactionRange[]>
}

/** A redactor built by {@link createRedactor}. Neither method throws. */
export interface Redactor {
  /**
   * Replace each secret in `text` with `[REDACTED:<rule>]`. When a pass fails,
   * the whole text becomes `[REDACTED:redactor-error]`.
   */
  redact(text: string): Promise<{ text: Redacted; redactions: Redactions }>
  /**
   * Redact every string in a parsed JSON value, object keys included.
   *
   * - Under a secret-named key (`password`, `pass`, `token`, `apiKey`,
   *   `cookie`, `authorization`, `auth`...), a non-empty string or an object is
   *   replaced whole. So is a string under `session`.
   * - A number under a secret-named key is replaced too, unless the key has a
   *   word for a count or limit (`token_count`, `tokenLimit`) or is a token plural
   *   (`input_tokens`, `tokensUsed`). Booleans are kept.
   * - A `Date` becomes its ISO string, an `Error` its name, message, stack,
   *   own fields, `cause` and (an `AggregateError`) `errors`, a `Map` an
   *   object, a `Set` an array and a `BigInt` its decimal string. An
   *   `AggregateError`'s `cause` that is one of its `errors` is written there alone.
   * - A value with a `toJSON` method (a `URL`, a `Buffer`) is replaced by what
   *   it returns, then redacted. Other functions and symbols are dropped, as
   *   JSON drops them, so nothing runs at write time.
   * - Two keys that redact to the same text are kept apart as `key`, `key#2`...
   * - A cycle becomes `[Circular]`, and nesting deeper than 64 levels
   *   `[MaxDepth]`.
   *
   * When a pass fails on one string, that string alone becomes
   * `[REDACTED:redactor-error]`. When the walk fails (a `toJSON` or a getter
   * throws), the whole value does.
   */
  redactJson(value: unknown): Promise<{ value: unknown; redactions: Redactions }>
}

/** Name segments (split on `_`/`-`) that mark an env var as secret. */
const ENV_SECRET_SEGMENTS = new Set([
  'KEY',
  'TOKEN',
  'SECRET',
  'PASSWORD',
  'PASSWD',
  'PASS',
  'CREDENTIAL',
  'CREDENTIALS',
  'AUTH',
  'PRIVATE',
])
/** Names that look secret but hold a path or socket, not a secret. */
const ENV_DENY_NAMES = new Set(['SSH_AUTH_SOCK', 'GPG_AGENT_INFO'])
const ENV_DENY_TAILS = new Set(['PATH', 'FILE', 'SOCK', 'DIR'])
const MAX_JSON_DEPTH = 64
const ENV_MIN_LENGTH = 8
/** What a text or a value becomes when redacting it failed. Internal, not exported from the package entry. */
export const FAILED_CLOSED = '[REDACTED:redactor-error]'
const SECRETLINT_PREFIX = '@secretlint/secretlint-rule-'
const ENTROPY_MIN = 4.0
/** An unterminated PEM block is redacted to its end, up to this many chars. */
const PEM_OPEN_CAP = 16384

type Lint = (text: string) => Promise<RedactionRange[]>

let secretlint: Promise<Lint> | undefined

/**
 * secretlint, loaded on the first text that could hold a secret, so importing
 * this entry stays cheap. A load failure rejects, so that call fails closed, and
 * is forgotten, so the next call tries again.
 */
function loadSecretlint(): Promise<Lint> {
  secretlint ??= Promise.all([
    import('@secretlint/core'),
    import('@secretlint/secretlint-rule-preset-recommend'),
  ]).then(([{ lintSource }, { rules }]) => {
    // The preset's rules one by one, as the preset itself registers them, minus its comment
    // filter: a `secretlint-disable` comment in the text being logged must not switch a rule off.
    const config = {
      rules: rules
        .filter((rule) => rule.meta.id !== LINT_COMMENT_FILTER)
        .map((rule) => ({ id: rule.meta.id, rule })),
    }
    return async (text: string) => {
      const result = await lintSource({
        source: {
          content: sameOffsets(text),
          filePath: '/log.txt',
          ext: '.txt',
          contentType: 'text',
        },
        options: { config },
      })
      // Never read `message.message`: it echoes the secret.
      return result.messages.map((m): RedactionRange => [
        m.range[0],
        m.range[1],
        m.ruleId.replace(SECRETLINT_PREFIX, ''),
      ])
    }
  })
  secretlint.catch(() => {
    secretlint = undefined
  })
  return secretlint
}

/** The preset's rule that obeys `secretlint-disable` comments. */
export const LINT_COMMENT_FILTER = '@secretlint/secretlint-rule-filter-comments'

/**
 * `text` with a leading byte-order mark turned into a space, so secretlint's ranges index the
 * original: secretlint drops the mark before it counts offsets.
 */
function sameOffsets(text: string): string {
  return text.startsWith('\uFEFF') ? ` ${text.slice(1)}` : text
}

/**
 * Whether secretlint can find anything in `text`. Every shape in its recommended preset is a
 * contiguous token of 16+ characters, a `://` connection string or a `-----BEGIN` block, so
 * short keys and prose of short words (most of a transcript line) skip the lint call.
 */
const LINT_CANDIDATE = /\S{16}|:\/\/|-----/

async function secretlintRanges(text: string): Promise<RedactionRange[]> {
  if (!LINT_CANDIDATE.test(text)) return []
  return (await loadSecretlint())(text)
}

/** A regex whose one capture group is the secret; the rest of the match is kept as context. */
interface GroupRule {
  id: string
  re: RegExp
  /** Extra filter on the captured value. `before` is the text right before the match, 64 characters at most. */
  accept?: (value: string, match: string, before: string) => boolean
  /** Trailing characters trimmed off the captured value. */
  trim?: RegExp
}

/**
 * A regex that ends where the secret starts. Its groups `slashes` and `quote` are the
 * quote that opens the value, with the backslashes in front of it when the text is JSON
 * inside a string (`\"`); unset when the value has none. A scan finds the end, since a
 * value may hold quotes of its own.
 */
interface ScanRule {
  id: string
  re: RegExp
  /** Where a value that no quote opens ends. */
  unquotedEnd?: (text: string, start: number) => number
  /** The shortest value, in characters, that is a secret when a quote closes it. */
  min: number
}

/** The shortest value, in characters, that is a secret when no quote closes it. */
const MIN_OPEN = 6

const GROUP_RULES: GroupRule[] = [
  {
    id: 'jwt',
    re: /(eyJ[A-Za-z0-9_-]{5,200}\.eyJ[A-Za-z0-9_-]{5,4000}\.[A-Za-z0-9_-]{5,600})/dg,
  },
  {
    // Provider API keys the preset's strict shapes can miss (it also needs the
    // AWS secret beside an access key id before it reports either).
    id: 'provider-key',
    re: /\b(sk-(?:ant-|proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}|(?:AKIA|ASIA)[A-Z0-9]{16}\b)/dg,
  },
  {
    id: 'connection-password',
    re: /[A-Za-z][A-Za-z0-9+.-]{1,20}:\/\/[^\s:@/]{1,100}:([^\s@/]{1,200})@/dg,
  },
  {
    id: 'auth-scheme',
    re: /\b(?:proxy-)?authorization(?:\\{0,15}["'])?\s{0,4}[:=]\s{0,4}(?:\\{0,15}["'])?(?:basic|bearer|token)\s{1,5}([^\s"']{6,})/dgi,
    trim: /\\+$/,
  },
  {
    id: 'bearer',
    re: /\bbearer\s{1,5}([A-Za-z0-9._~+/=-]{8,})/dgi,
  },
  {
    id: 'assigned-secret',
    // Key name (any prefix), then an identifier tail so SECRET_KEY, client_secret_key
    // and STRIPE_SECRET_KEY match; `auth` takes no tail so `author:` does not, and `pass`
    // stands alone so `bypass` and `pass_through` do not. `tokenizer` is a model setting.
    // A quoted value is the scan rule's.
    re: /(?:(?:password|passwd|pwd|secret|token(?!izer)|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)[A-Za-z0-9_-]{0,30}|auth(?![A-Za-z])|(?<![A-Za-z])pass(?:phrase)?(?![A-Za-z0-9_-]))(?:\\{0,15}["'])?\s{0,8}[:=]\s{0,8}([^\s"']{6,})/dgi,
    trim: /[,;)}\]\\]+$/,
    accept: (v, match, before) =>
      !looksLikeCode(v, PASSWORD_LIKE_KEY.test(match)) &&
      !(TOKEN_COUNT_KEY.test(match) && /^\d+$/.test(v)) &&
      !isPwdPath(v, match, before),
  },
  {
    // `password: correct horse battery staple` (YAML, logs) or `password = ...` (.ini): under
    // a password-like key the unquoted value runs to the end of the line, spaces and all. A
    // shell `PASSWORD=x y` assigns only `x`, so the rule above, which stops at a space, fits it.
    id: 'assigned-secret',
    re: /(?:(?:password|passwd|pwd|secret)[A-Za-z0-9_-]{0,30}|(?<![A-Za-z])pass(?:phrase)?(?![A-Za-z0-9_-]))["']?(?:\s{0,8}:|\s{1,8}=)[ \t]{1,8}([^\s"'][^\r\n]{5,399})/dgi,
    trim: /\s+$/,
    accept: (v, match, before) => !looksLikeCode(v, true) && !isPwdPath(v, match, before),
  },
  {
    // A long high-entropy token right after a key-ish word: git SHAs, UUIDs
    // and base64 in prose have no such word in front of them and survive.
    id: 'high-entropy',
    re: /(?:key|token|secret|bearer|authorization)(?:[\s:="'([]|\\{1,15}["']){1,20}([A-Za-z0-9+/=_-]{20,})/dgi,
    accept: (v) => shannonEntropy(v) >= ENTROPY_MIN,
  },
]

const SCAN_RULES: ScanRule[] = [
  {
    id: 'auth-digest',
    re: /\b(?:proxy-)?authorization(?:\\{0,15}["'])?\s{0,4}[:=]\s{0,4}(?:(?<slashes>\\{0,15})(?<quote>["']))?digest\s{1,5}/gi,
    // The parameters may be written in a way `headerEnd` does not follow, so 400
    // characters of the line always go, unless a quote opens and closes the value.
    unquotedEnd: (text, start) =>
      Math.max(headerEnd(text, start), Math.min(lineEnd(text, start, start + 400), start + 400)),
    min: MIN_OPEN,
  },
  {
    id: 'cookie',
    re: /\b(?:set-)?cookie(?:\\{0,15}["'])?\s{0,4}[:=]\s{0,4}(?:(?<slashes>\\{0,15})(?<quote>["']))?/gi,
    unquotedEnd: headerEnd,
    min: MIN_OPEN,
  },
  {
    // The quoted values of the first `assigned-secret` rule's keys.
    id: 'assigned-secret',
    re: /(?:(?:password|passwd|pwd|secret|token(?!izer)|api[_-]?key|access[_-]?key|private[_-]?key|credentials?)[A-Za-z0-9_-]{0,30}|auth(?![A-Za-z])|(?<![A-Za-z])pass(?:phrase)?(?![A-Za-z0-9_-]))(?:\\{0,15}["'])?\s{0,8}[:=]\s{0,8}(?<slashes>\\{0,15})(?<quote>["'])/gi,
    min: 1,
  },
]

/**
 * The match starts with a password-like key name (`DB_PASSWORD=`, `pwd:`), whose value counts
 * as code only when it is a variable reference or a type name.
 */
const PASSWORD_LIKE_KEY = /^[A-Za-z0-9_-]*(?:pass|pwd|secret)/i

const PWD_KEY = /^pwd(?:\\*["'])?\s*[:=]/i

/**
 * What may stand right before `pwd` in a shell's own variables: nothing, a flag's dashes, or
 * `OLD`. Not a `.`, `?`, `&` or `;`, as in `db.pwd=`, `?user=u&pwd=` and `Uid=sa;Pwd=`. In JSON,
 * `\n`, `\r` or `\t` may stand there for a line break or a tab.
 */
const PWD_BEFORE = /(?:^|[^A-Za-z0-9_.?&;-]|\\[nrt])-*(?:[oO][lL][dD])?$/

/**
 * An unquoted path under `PWD` or `OLDPWD`, the shell's directories, is no secret. The match
 * starts at `pwd`, so only `before` tells `PWD` from `DB_PWD`.
 */
const isPwdPath = (v: string, match: string, before: string): boolean =>
  PWD_KEY.test(match) && PWD_BEFORE.test(before) && /^(?:\/|~(?:\/|$)|[A-Za-z]:[\\/])/.test(v)

/** The words of a key whose number is a count or a limit, not a secret: `token_count`, `tokenLimit`. */
const COUNT_WORD =
  /^(?:counts?|limits?|budgets?|totals?|max|maximum|min|minimum|(?:max|min|total)tokens?|tokens?(?:count|limit|budget|total|max|min))$/

/** The words of `key`, split at case changes and at anything that is not a letter or a digit, in lower case. */
const keyWords = (key: string): string[] =>
  key
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .map((word) => word.toLowerCase())

/** Whether a number under `key` is a count or a limit. Whole words only: `adminPassword` holds `min`. */
const isCountKey = (key: string): boolean => keyWords(key).some((word) => COUNT_WORD.test(word))

/** A key that counts tokens (`input_tokens`, `cache_read_tokens`), whose number is not a secret. */
const TOKEN_COUNT_KEY = /^[A-Za-z0-9_-]*tokens(?:\\*["'])?\s*[:=]/i

/**
 * Object keys whose value is a secret (`auth` only exactly: `author` is not one; `pass` only as
 * a whole segment: `db_pass`, not `bypass`). `pwd` is left out: as a key it is usually a
 * directory. {@link TOKEN_KEY} adds `token`.
 */
const SECRET_KEY =
  /password|passwd|passphrase|(?:^|[_-])pass$|secret|api[_-]?key|access[_-]?key|private[_-]?key|credential|cookie|authorization|^auth$/i

/**
 * `token` in a key, but not in `tokenizer` or a plural, which is a count (`input_tokens`,
 * `tokensUsed`, `completion_tokens_details`). A plural's `s` ends a word, so `tokenString`,
 * `tokenSource` and `tokenstore` are no plurals.
 */
const TOKEN_KEY =
  /[Tt][Oo][Kk][Ee](?:n(?!s(?![a-z]))|N(?!S(?![A-Za-z])|s(?![a-z])))(?![Ii][Zz][Ee][Rr])/

const isSecretKey = (key: string): boolean => SECRET_KEY.test(key) || TOKEN_KEY.test(key)

/**
 * A key whose STRING value is a secret but whose object value is structure (`session: {id}`).
 * Anchored, so `sessionId` (an id, not a credential) does not match.
 */
const SECRET_STRING_KEY = /^session$/i

const PEM_BEGIN = /-----BEGIN [A-Z ]{0,30}PRIVATE KEY(?: BLOCK)?-----/g

const TYPE_WORDS =
  /^(?:string|number|boolean|any|unknown|null|undefined|true|false|none|str|int|bool)$/i

/**
 * The receivers a member chain may start with to read as code: `token = session.id`. A dotted
 * run of letters with any other first word (`api_key=abcdefgh.ijklmnop`) is a value, not a
 * reference.
 */
const CODE_RECEIVERS = new Set([
  'this',
  'self',
  'session',
  'env',
  'process',
  'config',
  'cfg',
  'opts',
  'options',
  'args',
  'params',
  'ctx',
  'context',
  'req',
  'request',
  'res',
  'response',
  'input',
  'state',
  'props',
  'user',
  'secrets',
])

/**
 * A shell variable reference (`$API_TOKEN`, `${API_TOKEN}`), not a value: an env var name is
 * upper-case. The closing brace is optional because the trailing-punctuation trim takes it.
 */
const SHELL_VAR = /^\$(?:[A-Z_][A-Z0-9_]*|\{[A-Za-z_][A-Za-z0-9_]*\}?)$/

/**
 * An unquoted value that is code, not a secret: a call, member chain off a known receiver
 * ({@link CODE_RECEIVERS}), type name or variable reference. `referencesOnly` (a password-like
 * key) keeps just the last two: a dotted word run under `password=` is a passphrase.
 */
function looksLikeCode(v: string, referencesOnly = false): boolean {
  if (SHELL_VAR.test(v) || v.startsWith('process.env.')) return true
  if (TYPE_WORDS.test(v)) return true
  if (referencesOnly) return false
  return (
    /^[A-Za-z_$][\w$]*(?:\.[\w$]+)*\(/.test(v) ||
    (/^[A-Za-z_$][\w$]*(?:\.[\w$]+)+;?$/.test(v) &&
      !/\d/.test(v) &&
      CODE_RECEIVERS.has(v.slice(0, v.indexOf('.')).toLowerCase()))
  )
}

function shannonEntropy(s: string): number {
  const freq = new Map<string, number>()
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1)
  let h = 0
  for (const n of freq.values()) {
    const p = n / s.length
    h -= p * Math.log2(p)
  }
  return h
}

function groupRanges(text: string, rule: GroupRule): RedactionRange[] {
  const out: RedactionRange[] = []
  for (const m of text.matchAll(rule.re)) {
    const indices = (m as RegExpMatchArray & { indices?: ([number, number] | undefined)[] }).indices
    if (!indices) continue
    const span = indices[1]
    if (!span) continue
    const [start] = span
    let [, end] = span
    if (rule.trim) end = start + text.slice(start, end).replace(rule.trim, '').length
    if (end <= start) continue
    const before = text.slice(Math.max(0, m.index - 64), m.index)
    if (rule.accept && !rule.accept(text.slice(start, end), m[0], before)) continue
    out.push([start, end, rule.id])
  }
  return out
}

function scanRanges(text: string, { id, re, unquotedEnd, min }: ScanRule): RedactionRange[] {
  const out: RedactionRange[] = []
  re.lastIndex = 0
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const start = re.lastIndex
    const { slashes = '', quote } = m.groups ?? {}
    let end: number
    let length: number
    let shortest = MIN_OPEN
    let next: number | undefined
    if (quote !== undefined) {
      const close = quoteClose(text, start, quote, slashes.length)
      end = close.end
      if (close.after !== null) shortest = min
      if (!unquotedEnd) {
        // The quote closes a string that ends in the key: `msg="invalid token:" id=1`,
        // `log("token:", token)`, `{"stdout":"Password:","exit":1}`.
        const own = close.after !== null && !close.outer
        const after = own ? /^\s*,\s*$/ : /^[\s,;:.+>)\]}]/
        if (after.test(text.slice(start, end))) continue
      }
      // A header printed with its quotes not escaped: `"cookie": "theme="dark"; sid=..."`.
      if (unquotedEnd) {
        const closed = AFTER_VALUE.test(text[close.after ?? text.length] ?? '')
        end = Math.max(end, (closed ? headerEnd : unquotedEnd)(text, start))
      }
      // A key inside the value may have a value that runs past this one's end. When only
      // `headerEnd` got here, the line would be read again for every header in it.
      if (end === close.end) next = start
      length = end - start
    } else {
      end = unquotedEnd?.(text, start) ?? start
      // Up to four spaces in front count: `Cookie: a=bcd` is long enough.
      length = end - start + (/\s{0,4}$/.exec(text.slice(start - 4, start))?.[0].length ?? 0)
    }
    if (length < shortest || end <= start) continue
    out.push([start, end, id])
    re.lastIndex = next ?? end
  }
  return out
}

/** The end of the line that holds `from`, or `limit` when the line runs past it. */
function lineEnd(text: string, from: number, limit = text.length): number {
  let i = from
  while (i < limit && i < text.length && text[i] !== '\n' && text[i] !== '\r') i++
  return i
}

/**
 * Where the value from `start`, opened by `quote` behind `slashes` backslashes, ends. JSON
 * inside a string escapes its quotes once for each string around it: an opening `\"` is closed
 * by a `\"`, while `\\\"` is a quote of the value's own. A quote behind fewer backslashes closes
 * a string around the value, and so the value too. `after` is the index past the closing quote,
 * and `null` when the line ends first.
 */
function quoteClose(
  text: string,
  start: number,
  quote: string,
  slashes: number,
): { end: number; after: number | null; outer: boolean } {
  let run = 0
  let i = start
  for (; i < text.length && text[i] !== '\n' && text[i] !== '\r'; i++) {
    if (text[i] === quote) {
      const outer = run < slashes
      if (outer || run % (2 * (slashes + 1)) === slashes) {
        return { end: i - (outer ? run : slashes), after: i + 1, outer }
      }
    }
    run = text[i] === '\\' ? run + 1 : 0
  }
  return { end: i, after: null, outer: false }
}

/** The most backslashes in front of a quote that JSON inside strings is followed through. */
const MAX_SLASHES = 15

/** What follows a quoted value inside a header's value. */
const AFTER_QUOTED = /^[;,\s"'\\]?$/

/** What follows the quote that closes a whole header value. After anything else it is a quote inside it. */
const AFTER_VALUE = /^[;,:\s"'\\)}\]]?$/

/**
 * Where a header value from `start`, with no quote of its own around it, ends: the end of the
 * line, or a quote that closes a string around the header (`-H "Cookie: a=b"`). A quoted value
 * inside it (`theme="dark"; sid=...`) is part of it: its quote stands after a `=`, and a `;`, a
 * `,`, a space, a quote, a backslash or the end follows it. Its quote has {@link MAX_SLASHES}
 * backslashes at most, so that few quotes on a line are looked for in vain.
 */
function headerEnd(text: string, start: number): number {
  let run = 0
  let i = start
  while (i < text.length && text[i] !== '\n' && text[i] !== '\r') {
    const c = text[i]!
    if (c === '"' || c === "'") {
      const open = i - run
      if (open === start || text[open - 1] !== '=' || run > MAX_SLASHES) return open
      const close = quoteClose(text, i + 1, c, run)
      if (close.after === null) return open
      if (close.outer) return close.end
      if (!AFTER_QUOTED.test(text[close.after] ?? '')) return open
      i = close.after
      run = 0
      continue
    }
    run = c === '\\' ? run + 1 : 0
    i++
  }
  return i
}

/** PEM private keys by `indexOf` scan: linear, however many headers appear. */
function pemRanges(text: string): RedactionRange[] {
  const out: RedactionRange[] = []
  PEM_BEGIN.lastIndex = 0
  for (let m = PEM_BEGIN.exec(text); m; m = PEM_BEGIN.exec(text)) {
    const start = m.index
    const bodyStart = start + m[0].length
    let end = -1
    const endMark = text.indexOf('-----END ', bodyStart)
    if (endMark !== -1) {
      const close = text.indexOf('-----', endMark + '-----END '.length)
      if (close !== -1) end = close + '-----'.length
    }
    if (end === -1) end = Math.min(text.length, bodyStart + PEM_OPEN_CAP)
    out.push([start, end, 'private-key'])
    PEM_BEGIN.lastIndex = end
  }
  return out
}

function builtinRanges(text: string): RedactionRange[] {
  const ranges = [
    ...pemRanges(text),
    ...GROUP_RULES.flatMap((r) => groupRanges(text, r)),
    ...SCAN_RULES.flatMap((r) => scanRanges(text, r)),
  ]
  // A range that ends at a length limit may end between the halves of a surrogate pair.
  return ranges.map(([start, end, rule]) => [start, splitsPair(text, end) ? end + 1 : end, rule])
}

/** Whether `at` is between the two halves of a surrogate pair. */
const splitsPair = (text: string, at: number): boolean =>
  /^[\uD800-\uDBFF][\uDC00-\uDFFF]$/.test(text.slice(at - 1, at + 1))

function isSecretEnvName(name: string): boolean {
  const upper = name.toUpperCase()
  if (ENV_DENY_NAMES.has(upper)) return false
  const parts = upper.split(/[_-]+/)
  if (ENV_DENY_TAILS.has(parts[parts.length - 1]!)) return false
  return parts.some((p) => ENV_SECRET_SEGMENTS.has(p)) || upper.includes('APIKEY')
}

/** Secret env values, longest first, paired with their `env:<NAME>` rule id. */
function secretEnvValues(
  env: Record<string, string | undefined>,
  extraNames: string[],
): [value: string, rule: string][] {
  const extra = new Set(extraNames)
  const out: [string, string][] = []
  for (const [name, value] of Object.entries(env)) {
    if (value === undefined || value.length < ENV_MIN_LENGTH) continue
    if (extra.has(name) || isSecretEnvName(name)) out.push([value, `env:${name}`])
  }
  return out.sort((a, b) => b[0].length - a[0].length)
}

function envRanges(text: string, values: [string, string][]): RedactionRange[] {
  const out: RedactionRange[] = []
  for (const [value, rule] of values) {
    for (let at = text.indexOf(value); at !== -1; at = text.indexOf(value, at + value.length)) {
      out.push([at, at + value.length, rule])
    }
  }
  return out
}

/** Merge overlapping or adjacent ranges; the earliest start keeps its rule. */
function mergeRanges(ranges: RedactionRange[]): RedactionRange[] {
  // Sorts in place: the caller's array is built fresh for each text.
  const sorted = ranges.sort((a, b) => a[0] - b[0] || b[1] - a[1])
  const merged: [number, number, string][] = []
  for (const [start, end, rule] of sorted) {
    const last = merged[merged.length - 1]
    if (last && start <= last[1]) last[1] = Math.max(last[1], end)
    else merged.push([start, end, rule])
  }
  return merged
}

function splice(
  text: string,
  merged: RedactionRange[],
): { text: string; redactions: Record<string, number> } {
  const redactions: Record<string, number> = {}
  const pieces: string[] = []
  let at = 0
  for (const [start, end, rule] of merged) {
    pieces.push(text.slice(at, start), `[REDACTED:${rule}]`)
    at = end
    count(redactions, rule)
  }
  pieces.push(text.slice(at))
  return { text: pieces.join(''), redactions }
}

/**
 * `key`, or `key#2`, `key#3`... when `out` already has it: two secrets used as keys redact to
 * the same `[REDACTED:<rule>]` and must not overwrite each other.
 */
function uniqueKey(out: object, key: string): string {
  if (!Object.hasOwn(out, key)) return key
  let n = 2
  while (Object.hasOwn(out, `${key}#${n}`)) n++
  return `${key}#${n}`
}

/**
 * An `Error` as JSON-like entries: its name, message and stack, its own fields (`code`,
 * `errno`, `path`...), and its `cause` and an `AggregateError`'s `errors`, which are not
 * enumerable but are the diagnosis. A `cause` that is also one of the `errors` is listed
 * there alone, so nested retries that carry both do not double the output at each level.
 */
function errorEntries(e: Error): [string, unknown][] {
  const errors: unknown = e instanceof AggregateError ? e.errors : undefined
  const listed = Array.isArray(errors) && errors.includes(e.cause)
  const own = Object.entries(e).filter(
    ([k]) => k !== 'name' && k !== 'message' && k !== 'stack' && !(k === 'cause' && listed),
  )
  return [
    ['name', e.name],
    ['message', e.message],
    ...(e.stack === undefined ? [] : [['stack', e.stack] as [string, unknown]]),
    ...own,
    ...(e.cause === undefined || listed || own.some(([k]) => k === 'cause')
      ? []
      : [['cause', e.cause] as [string, unknown]]),
    ...(errors === undefined || own.some(([k]) => k === 'errors')
      ? []
      : [['errors', errors] as [string, unknown]]),
  ]
}

/** The primitive in a boxed one (`new String('x')`); any other value as it is. */
function unbox(v: unknown): unknown {
  return v instanceof String || v instanceof Number || v instanceof Boolean || v instanceof BigInt
    ? v.valueOf()
    : v
}

/**
 * Whether `toJSON` is the one every `Date` has, or one that a polyfill gave every `Map`, `Set`
 * or array. Those hide nothing, and the walk writes these types better.
 */
function isBuiltinToJSON(v: object, toJSON: unknown): boolean {
  return [Date, Map, Set, Array].some(
    (type) => v instanceof type && (type.prototype as { toJSON?: unknown }).toJSON === toJSON,
  )
}

/** Add `n` replacements by `rule` to `into`. */
function count(into: Redactions, rule: string, n = 1): void {
  into[rule] = (into[rule] ?? 0) + n
}

/** Add the per-rule counts in `from` into `into`, for a caller that redacts several values into one line. */
export function mergeRedactions(into: Redactions, from: Readonly<Redactions>): void {
  for (const [rule, n] of Object.entries(from)) count(into, rule, n)
}

/**
 * Build a redactor. Secret-named environment values are read once, here.
 *
 * @throws An `Error` naming the pattern when an `extraPatterns` regex does not
 * compile or has a shape that risks catastrophic backtracking.
 */
export function createRedactor(opts: RedactorOptions = {}): Redactor {
  const envValues = secretEnvValues(opts.env ?? process.env, opts.envNames ?? [])
  const lint = opts.lint ?? secretlintRanges
  const custom = (opts.extraPatterns ?? []).map(({ id, regex }) => {
    const problem = redactPatternProblem(regex)
    if (problem !== null) throw new Error(`invalid redaction pattern '${id}': ${problem}`)
    return { rule: `custom:${id}`, re: new RegExp(regex, 'g') }
  })

  async function redact(text: string) {
    try {
      const ranges: RedactionRange[] = [
        ...(await lint(text)),
        ...builtinRanges(text),
        ...envRanges(text, envValues),
      ]
      // A custom pattern runs unbounded: V8 has no backtracking step limit, so a bad match
      // blocks until it ends. Only the check in createRedactor guards it.
      for (const { rule, re } of custom) {
        for (const m of text.matchAll(re)) {
          if (m[0].length > 0) ranges.push([m.index, m.index + m[0].length, rule])
        }
      }
      // Most lines hold no secret: skip the merge and the splice.
      if (ranges.length === 0) return { text: text as Redacted, redactions: {} }
      const { text: out, redactions } = splice(text, mergeRanges(ranges))
      return { text: out as Redacted, redactions }
    } catch {
      return { text: FAILED_CLOSED as Redacted, redactions: { 'redactor-error': 1 } }
    }
  }

  async function redactJson(value: unknown) {
    const redactions: Record<string, number> = {}
    const ancestors = new WeakSet<object>()
    async function str(v: string): Promise<string> {
      const r = await redact(v)
      mergeRedactions(redactions, r.redactions)
      return r.text
    }
    async function walk(v: unknown, depth: number): Promise<unknown> {
      if (typeof v === 'string') return str(v)
      // JSON.stringify throws on a BigInt; a function (an own `toJSON` included) would run at
      // write time and emit what it returns, unredacted. Symbols are dropped as JSON drops them.
      if (typeof v === 'bigint') return v.toString()
      if (typeof v === 'function' || typeof v === 'symbol') return undefined
      if (v === null || typeof v !== 'object') return v
      // A boxed primitive (`new String(secret)`) would otherwise be walked one character per key.
      const plain = unbox(v)
      if (plain !== v) return walk(plain, depth)
      if (depth >= MAX_JSON_DEPTH) return '[MaxDepth]'
      if (ancestors.has(v)) return '[Circular]'
      ancestors.add(v)
      try {
        // What JSON.stringify would write (URL, Buffer, a class with its own toJSON), redacted.
        // Called here, before the walk, so nothing runs after redaction. It comes first: an
        // array or a Set whose `toJSON` hides its items must not be written item by item.
        const toJSON: unknown = (v as { toJSON?: unknown }).toJSON
        if (typeof toJSON === 'function' && !isBuiltinToJSON(v, toJSON)) {
          const json: unknown = toJSON.call(v, '')
          // One that returns the value itself says to write it as it is.
          if (json !== v) return await walk(json, depth + 1)
        }
        if (v instanceof Date) return Number.isNaN(v.getTime()) ? 'Invalid Date' : v.toISOString()
        if (Array.isArray(v) || v instanceof Set) {
          const out: unknown[] = []
          // An array slot keeps its place: a dropped function becomes null, as in JSON.
          for (const item of v) out.push((await walk(item, depth + 1)) ?? null)
          return out
        }
        const entries: [string, unknown][] =
          v instanceof Map
            ? [...v].map(([k, item]) => [String(k), item])
            : v instanceof Error
              ? errorEntries(v)
              : Object.entries(v)
        const out: Record<string, unknown> = {}
        for (const [k, boxed] of entries) {
          const item = unbox(boxed)
          if (typeof item === 'function' || typeof item === 'symbol' || item === undefined) continue
          const key = uniqueKey(out, await str(k))
          // A per-string pass cannot see that `{ "password": "hunter22" }` is a secret.
          const blank =
            (isSecretKey(k) &&
              ((typeof item === 'string' && item.length > 0) ||
                (item !== null && typeof item === 'object') ||
                ((typeof item === 'number' || typeof item === 'bigint') && !isCountKey(k)))) ||
            (SECRET_STRING_KEY.test(k) && typeof item === 'string' && item.length > 0)
          if (blank) count(redactions, 'assigned-secret')
          const value = blank ? '[REDACTED:assigned-secret]' : await walk(item, depth + 1)
          // defineProperty: a plain `out['__proto__'] = ...` would set the prototype, not a key.
          Object.defineProperty(out, key, {
            value,
            enumerable: true,
            writable: true,
            configurable: true,
          })
        }
        return out
      } finally {
        ancestors.delete(v)
      }
    }
    try {
      return { value: await walk(value, 0), redactions }
    } catch {
      return {
        value: FAILED_CLOSED,
        redactions: { ...redactions, 'redactor-error': 1 },
      }
    }
  }

  return { redact, redactJson }
}
