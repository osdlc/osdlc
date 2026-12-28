/**
 * Imports betterleaks' rules as the redactor's secret rules.
 *
 *   git clone --depth 1 --branch v2.0.3 https://github.com/betterleaks/betterleaks <checkout>
 *   pnpm --filter @osdlc/observe rules:import <checkout>
 *
 * Reads `config/betterleaks.toml` and writes `src/secret-rules.json`, and the same bytes to the
 * Rust crate's `data/secret-rules.json`, and a sample for each rule to the conformance suite. Run
 * `conformance:write` after it, and `cargo test -p agent-observe`. Pin a tag, and import a newer one on purpose: read the
 * diff, and run the tests of both packages.
 *
 * What is kept of a rule: its id, its regex in the shared form (`re2.ts`), its keywords, the
 * capture group that holds the secret, and its filter as a list of tests. A filter this does not
 * know stops the import, so a new kind of filter is never dropped in silence.
 *
 * What is left out, and why, is `dropReason` and `filterTests` below.
 */
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import { Git } from '@osdlc/typed-git'
import { parse } from 'smol-toml'

import type { SecretRule, SecretRuleFile, SecretRuleTest } from '../src/secret-rules.ts'
import { LOCAL_RULES } from './local-secret-rules.ts'
import { portablePattern } from './re2.ts'
import { writeSecretRuleCases } from './write-secret-rule-cases.ts'

const TS_DATA = resolve(import.meta.dirname, '../src/secret-rules.json')
const RUST_DATA = resolve(import.meta.dirname, '../../../rust/agent-observe/data/secret-rules.json')

/** A rule as betterleaks writes it, as far as this reads it. */
export interface UpstreamRule {
  id: string
  regex?: string
  path?: string
  keywords?: string[]
  valueGroup?: number
  confidence: string
  filter?: string
  skipReport?: boolean
}

/**
 * betterleaks does not report these alone: they are parts of a secret made of several. Most such
 * parts are names (a client id, a host), which a log may keep. These are secret by themselves.
 */
const SECRET_PARTS = new Set([
  'alibaba-sts-security-token',
  'aws-secret-access-key',
  'exoscale-api-secret',
  'ovh-consumer-key',
  'polymarket-api-secret',
  'polymarket-passphrase',
])

/** Why the redactor does without a rule, or null when it takes it. */
export function dropReason(rule: UpstreamRule): string | null {
  if (!rule.regex) return 'it has no regex: it matches a file by its path'
  if (rule.path) return 'it holds only for files with a given path, and a log line has none'
  if (rule.confidence === 'low') return "low confidence: the redactor's own rules cover assignments"
  if (rule.skipReport && !SECRET_PARTS.has(rule.id)) return 'it finds a name, not a secret'
  return null
}

/**
 * Filters written as programs, by rule id. Each keeps what a redactor needs and leaves out the
 * part that would only discard more. Leaving a part out redacts more, never less.
 */
const PROGRAM_FILTERS: Record<string, SecretRuleTest[]> = {
  // Left out: a look at the words before the match for `client`.
  'box-api-access-token': [{ entropyBelow: 3.5 }],
  // Left out: any password that starts with `test`, `pass` or another such word. A variable is kept.
  'curl-auth-user': [
    { entropyAtMost: 2 },
    { of: 'secret', matches: [String.raw`^[^:]+:["']?\$(?:[0-9A-Z_a-z]+|\{[^}]*\})["']?$`] },
  ],
  // Left out: the keys Google's own examples use.
  'gcp-api-key': [{ entropyAtMost: 4 }],
  // Left out: placeholder passwords and example hosts.
  'generic-credential-uri': [],
  // Left out: whether GitHub is named within 300 characters.
  'github-legacy-oauth-client-secret': [],
  // Left out: whether the middle part decodes to Mapbox's JSON.
  'mapbox-api-token': [{ entropyBelow: 4 }],
  'mapbox-secret-token': [{ entropyBelow: 4 }],
  // Left out: whether the value decodes to an email and a UUID.
  'upstash-developer-api-key.1': [],
}

/**
 * Limits put on a run that something must follow, by rule id, where `CONTEXT_CAP` does not reach
 * or is too loose. Without one, a long run with nothing after it takes quadratic time in
 * JavaScript. 64 and 63 are the most an email's name and a domain's label may have.
 *
 * The curl rules lose the run from `curl` to the option, since a long body may stand between them.
 * Their keyword still asks for `curl` in the text. The one for `-u` also leaves the space after the
 * secret, which the next option starts with, and reads a bare password to the end of the word.
 */
const LIMITS: Record<string, [from: string, to: string][]> = {
  'curl-auth-header': [
    [String.raw`\bcurl\b(?:.*?|.*?(?:[\r\n]{1,2}.*?){1,5})[ \t\n\r]`, String.raw`[ \t\n\r]`],
  ],
  'curl-auth-user': [
    [String.raw`\bcurl\b(?:.*|.*(?:[\r\n]{1,2}.*){1,5})[ \t\n\r]`, String.raw`[ \t\n\r]`],
    [String.raw`(?:\s|\z)`, ''],
    ['[\\w${}@.-]+', String.raw`[^\s"'\\;)|&<>\x60]+`],
  ],
  'maptiler-api-key-url': [['(?:[a-z0-9-]+\\.)*maptiler', '(?:[a-z0-9-]{1,63}\\.){0,8}maptiler']],
  'upstash-developer-api-key.1': [
    [
      '[a-z0-9_+%.-]+@[a-z0-9-]+(?:[.][a-z0-9-]+)+:',
      '[a-z0-9_+%.-]{1,64}@[a-z0-9-]{1,63}(?:[.][a-z0-9-]{1,63}){1,8}:',
    ],
  ],
}

function limited(id: string, regex: string): string {
  return (LIMITS[id] ?? []).reduce((out, [from, to]) => {
    if (!out.includes(from)) throw new Error(`${id}: ${from} is not in its regex`)
    return out.replaceAll(from, to)
  }, regex)
}

/** The rules whose capture groups hold a small part of the secret. All of the match is taken. */
const WHOLE_MATCH = new Set(['jwt-base64', 'microsoft-teams-webhook'])

/** The strings in `[...]`: raw in backticks, or quoted with escapes. */
function stringList(source: string): string[] {
  return [...source.matchAll(/`([^`]*)`|"((?:[^"\\]|\\.)*)"/g)].map(
    (m) => m[1] ?? (JSON.parse(`"${m[2]}"`) as string),
  )
}

/** A filter's pattern. It reads a match that was already found, so it has no context to limit. */
const testPattern = (pattern: string): string => portablePattern(pattern, true)

const CLAUSE = new RegExp(
  [
    String.raw`entropy\(finding\["secret"\]\)\s*(?<op><=?)\s*(?<least>[\d.]+)`,
    String.raw`(?<tokens>tokenRatio\(finding\["secret"\]\)\s*>=\s*[\d.]+)`,
    String.raw`(?<not>!?)matchesAny\((?:finding\["(?<of>secret|match)"\]|(?<path>attributes\["path"\])),\s*\[(?<patterns>(?:\s*(?:${'`[^`]*`'}|"(?:[^"\\]|\\.)*")\s*,?)*)\s*\]\)`,
    String.raw`containsAny\(finding\["secret"\],\s*\[(?<texts>[^\]]*)\]\)`,
    String.raw`lower\(finding\.secret\) endsWith "(?<ending>[^"]*)"`,
  ].join('|'),
  'y',
)

const literal = (text: string): string => text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')

/** A filter's tests: a match is no secret when any of them holds. */
export function filterTests(id: string, filter: string): SecretRuleTest[] {
  if (Object.hasOwn(PROGRAM_FILTERS, id)) return PROGRAM_FILTERS[id]!
  const out: SecretRuleTest[] = []
  const source = filter.trim()
  let at = 0
  while (at < source.length) {
    CLAUSE.lastIndex = at
    const g = CLAUSE.exec(source)?.groups
    if (!g) throw new Error(`${id}: a filter this does not know: ${source.slice(at)}`)
    if (g['op']) {
      const value = Number(g['least'])
      out.push(g['op'] === '<' ? { entropyBelow: value } : { entropyAtMost: value })
    } else if (g['patterns'] !== undefined && !g['path']) {
      const of = g['of'] as 'secret' | 'match'
      const patterns = stringList(g['patterns']).map(testPattern)
      out.push(g['not'] ? { of, matchesNone: patterns } : { of, matches: patterns })
    } else if (g['texts'] !== undefined) {
      const patterns = stringList(g['texts']).map((t) => testPattern(literal(t)))
      out.push({ of: 'secret', matches: patterns })
    } else if (g['ending'] !== undefined) {
      out.push({ of: 'secret', matches: [testPattern(`(?i)${literal(g['ending'])}$`)] })
    }
    // `tokenRatio` counts tokens of an OpenAI vocabulary, and a path test needs a file. Both
    // only discard matches, so without them the redactor redacts a little more.
    at = CLAUSE.lastIndex
    const next = /\s*(?:\|\|\s*|$)/y
    next.lastIndex = at
    if (!next.test(source))
      throw new Error(`${id}: a filter this does not know: ${source.slice(at)}`)
    at = next.lastIndex
  }
  return out
}

/** `rule` in the shared form. */
export function convertRule(rule: UpstreamRule): SecretRule {
  const tests = filterTests(rule.id, rule.filter ?? '')
  const whole = WHOLE_MATCH.has(rule.id)
  const group = whole ? 0 : rule.valueGroup || undefined
  return {
    id: rule.id,
    regex: portablePattern(limited(rule.id, rule.regex as string), whole),
    keywords: (rule.keywords ?? []).map((k) => k.toLowerCase()),
    ...(group === undefined ? {} : { group }),
    ...(tests.length > 0 ? { discard: tests } : {}),
  }
}

/**
 * The placeholders betterleaks discards for every rule (`$TOKEN`, `{{ token }}`, `****`). Its two
 * literal texts, the alphabet and a sample UUID, are left out: a key may hold either.
 */
function placeholders(filter: string): string[] {
  const list = /matchesAny\(finding\["secret"\], \[([\s\S]*?)\n\]\)/.exec(filter)
  if (!list) throw new Error('the global filter is not the one this knows')
  return stringList(list[1]!).map(testPattern)
}

/** The rule file, one rule on a line so that a diff reads rule by rule. */
export function serialize(file: SecretRuleFile): string {
  const { rules, ...head } = file
  const lines = rules.map((r) => `    ${JSON.stringify(r)}`).join(',\n')
  return `${JSON.stringify(head, null, 2).slice(0, -2)},\n  "rules": [\n${lines}\n  ]\n}\n`
}

function main(checkout: string): void {
  const git = new Git(checkout)
  const commit = git.revParse('HEAD')
  if (!commit) throw new Error(`no commit is checked out in ${checkout}`)
  const tag = git.raw(['describe', '--tags', '--exact-match', 'HEAD']).stdout.trim()
  const config = parse(
    readFileSync(join(checkout, 'config/betterleaks.toml'), 'utf8'),
  ) as unknown as {
    filter: string
    rules: UpstreamRule[]
  }
  const kept = config.rules.filter((rule) => {
    const reason = dropReason(rule)
    if (reason) process.stderr.write(`left out ${rule.id}: ${reason}\n`)
    return reason === null
  })
  const rules = [...kept, ...LOCAL_RULES]
  const twice = rules.find((rule, i) => rules.findIndex((r) => r.id === rule.id) !== i)
  if (twice) throw new Error(`two rules are called ${twice.id}`)
  const file: SecretRuleFile = {
    source: {
      name: 'betterleaks',
      url: 'https://github.com/betterleaks/betterleaks',
      tag,
      commit,
      license: 'MIT, Copyright (c) 2026 Zachary Rice. The full text is in LICENSE-betterleaks.',
    },
    placeholders: placeholders(config.filter),
    rules: rules.map(convertRule),
  }
  writeFileSync(TS_DATA, serialize(file))
  if (existsSync(resolve(RUST_DATA, '../..'))) copyFileSync(TS_DATA, RUST_DATA)
  writeSecretRuleCases(file)
  process.stderr.write(`${file.rules.length} rules from ${tag}. Now run conformance:write.\n`)
}

if (import.meta.main) {
  const checkout = process.argv[2]
  if (!checkout) throw new Error('usage: import-secret-rules.ts <betterleaks checkout>')
  main(resolve(checkout))
}
