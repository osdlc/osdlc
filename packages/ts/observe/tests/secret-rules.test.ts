/**
 * The secret rules. `packages/conformance/agent-observe` holds a sample for each rule, which the
 * Rust twin runs too. Here are the shapes the redactor found when secretlint was its rule set
 * (0.6 and before), in the places a log puts them: none of them may get through.
 *
 * Every secret is made up from a seed at run time, so none sits in the source.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { portablePattern } from '../scripts/re2.ts'
import { seeded } from '../scripts/sample-secret.ts'
import { createRedactor } from '../src/redactor.ts'
import { type SecretRuleFile, secretRuleFinder } from '../src/secret-rules.ts'

const file = JSON.parse(
  readFileSync(join(import.meta.dirname, '../src/secret-rules.json'), 'utf8'),
) as SecretRuleFile
const redactor = createRedactor({ env: {} })

const LOWER = 'abcdefghijklmnopqrstuvwxyz'
const UPPER = LOWER.toUpperCase()
const DIGIT = '0123456789'
const HEX = `${DIGIT}abcdef`
const ALNUM = LOWER + UPPER + DIGIT
const WORD = `${ALNUM}_`
const URL_SAFE = `${WORD}-`
const BASE64 = `${ALNUM}+/`

const random = seeded('secret-rules')
const between = (a: number, b: number) => a + Math.floor(random() * (b - a + 1))
const run = (from: string, least: number, most = least) =>
  Array.from({ length: between(least, most) }, () => from[between(0, from.length - 1)]).join('')
const pick = (...from: string[]) => from[between(0, from.length - 1)]!

/** Tokens, each put in every context below. */
const TOKENS: Record<string, () => string> = {
  npm: () => `npm_${run(WORD, 36)}`,
  slack: () =>
    `${pick('xoxb', 'xoxp', 'xoxa', 'xoxo', 'xoxr')}-${run(DIGIT, 12)}-${run(ALNUM, 24)}`,
  'slack app': () => `xapp-1-A${run(UPPER + DIGIT, 10)}-${run(DIGIT, 13)}-${run(HEX, 40)}`,
  'slack webhook': () =>
    `https://hooks.slack.com/services/T${run(UPPER, 9)}/B${run(UPPER, 9)}/${run(ALNUM, 24)}`,
  openai: () =>
    `sk-${pick('proj', 'svcacct', 'admin')}-${run(URL_SAFE, 74)}T3BlbkFJ${run(ALNUM, 74)}`,
  'openai, old': () => `sk-${run(ALNUM, 20)}T3BlbkFJ${run(ALNUM, 20)}`,
  anthropic: () => `sk-ant-api0${pick('1', '3')}-${run(URL_SAFE, 90, 128)}AA`,
  groq: () => `gsk_${run(ALNUM, 52)}`,
  huggingface: () => `hf_${run(LOWER + UPPER, 34)}`,
  linear: () => `lin_api_${run(WORD, 32, 128)}`,
  notion: () => `ntn_${run(DIGIT, 11)}${run(ALNUM, 35)}`,
  sendgrid: () => `SG.${run(URL_SAFE, 22)}.${run(URL_SAFE, 43)}`,
  shopify: () => `${pick('shppa', 'shpca', 'shpat', 'shpss')}_${run(ALNUM, 32, 64)}`,
  stripe: () => `${pick('sk', 'rk')}_${pick('live', 'test')}_${run(ALNUM, 24, 99)}`,
  github: () => `${pick('ghp', 'gho', 'ghu', 'ghs', 'ghr')}_${run(WORD, 36)}`,
  'github, fine-grained': () => `github_pat_${run(ALNUM, 22)}_${run(ALNUM, 59)}`,
  'github app': () =>
    `ghs_${run(DIGIT, 7)}_eyJ${run(URL_SAFE, 60)}.${run(URL_SAFE, 200)}.${run(URL_SAFE, 200)}`,
  gitlab: () => `glpat-${run(URL_SAFE, 20, 128)}`,
  'grafana cloud': () => `glc_${run(BASE64, 32, 400)}==`,
  'grafana service account': () => `glsa_${run(ALNUM, 32)}_${run(HEX, 8)}`,
  '1password': () => `ops_ey${run(BASE64, 100, 1280)}fQ==`,
  vault: () => `${pick('hvs', 'hvr')}.${run(URL_SAFE, 90, 120)}`,
  'vault batch': () => `hvb.${run(URL_SAFE, 138, 300)}`,
  vercel: () => `${pick('vcp', 'vci', 'vca', 'vcr', 'vck')}_${run(ALNUM, 20, 60)}`,
  databricks: () => `dapi${run(HEX, 32)}${pick('', '-2')}`,
  docker: () => `dckr_pat_${run(URL_SAFE, 27)}`,
  figma: () => `figd_${run(URL_SAFE, 40, 200)}`,
  cloudflare: () => `${pick('cfk', 'cfut', 'cfat')}_${run(ALNUM, 40)}${run(HEX, 8)}`,
  tailscale: () =>
    `tskey-${pick('auth', 'api', 'webhook')}-${run(WORD, 8, 40)}-${run(WORD, 16, 60)}`,
}

const CONTEXTS: ((token: string) => string)[] = [
  (t) => t,
  (t) => `using ${t} for the call`,
  (t) => `"${t}"`,
  (t) => `x=${t},`,
  (t) => `(${t}).`,
  (t) => `[${t}]`,
  (t) => `line\\n${t}\\n`,
  (t) => `_${t} `,
  (t) => `à ${t}é`,
  (t) => `\x1b[32m${t}\x1b[0m`,
  (t) => `key: \\u001b[1;33m${t}\\u001b[39m\\n`,
  (t) => `\\u003c${t}\\u003e`,
  (t) => `?key%3D${t}%26`,
]

/** Secrets that only their surroundings give away. */
const IN_CONTEXT: Record<string, () => [text: string, secret: string]> = {
  'aws key pair': () => {
    const s = run(BASE64, 40)
    return [`AWS_ACCESS_KEY_ID=AKIA${run(UPPER, 16)}\nAWS_SECRET_ACCESS_KEY=${s}`, s]
  },
  'npm registry': () => {
    const s = run(HEX, 36)
    return [`//registry.npmjs.org/:_authToken=${s}`, s]
  },
  'github oauth in a url': () => {
    const s = run(HEX, 40)
    return [`https://${s}:x-oauth-basic@github.com/acme/app`, s]
  },
  'basic auth': () => {
    const s = run(URL_SAFE, 4, 30)
    return [`${pick('https', 'http', 'ftp')}://${run(LOWER, 6)}:${s}@host.com/x`, s]
  },
  database: () => {
    const s = run(ALNUM, 6, 24)
    const scheme = pick('mongodb', 'mongodb+srv', 'mysql', 'jdbc:mysql', 'mysqlx', 'postgresql')
    return [`${scheme}://${run(LOWER, 6)}:${s}@db.internal/app`, s]
  },
  'database, in the query': () => {
    const s = run(ALNUM, 12)
    return [`postgres://db.internal/app?user=me&password=${s}`, s]
  },
  'gcp service account': () => {
    const s = run(BASE64, 400)
    const pem = ['-----BEGIN PRIVATE', 'KEY-----\n'].join(' ')
    return [JSON.stringify({ private_key: `${pem}MII${s}\n-----END PRIVATE KEY-----\n` }), s]
  },
}

/** Whether any 8 characters of `secret` in a row are still in `text`. */
function leaks(text: string, secret: string): boolean {
  const n = Math.min(8, secret.length)
  for (let i = 0; i + n <= secret.length; i++) {
    if (text.includes(secret.slice(i, i + n))) return true
  }
  return false
}

describe('what secretlint found is still found', () => {
  test.each(Object.entries(TOKENS))('%s, wherever it stands', async (_, make) => {
    for (let i = 0; i < 90; i++) {
      const token = make()
      const text = CONTEXTS[i % CONTEXTS.length]!(token)
      const out = (await redactor.redact(text)).text
      expect(leaks(out, token), `${text}\n${out}`).toBe(false)
    }
  })

  test.each(Object.entries(IN_CONTEXT))('%s', async (_, make) => {
    for (let i = 0; i < 90; i++) {
      const [text, secret] = make()
      const out = (await redactor.redact(text)).text
      expect(leaks(out, secret), `${text}\n${out}`).toBe(false)
    }
  })
})

test('a curl password is redacted whatever word it starts with, and a variable is kept', async () => {
  const password = `test${run(ALNUM, 12)}`
  const out = (await redactor.redact(`curl -u admin:${password} https://host.com`)).text
  expect(leaks(out, password)).toBe(false)
  const variable = 'curl -u admin:$PASSWORD https://host.com'
  expect((await redactor.redact(variable)).text).toBe(variable)
})

test.each(Object.entries(TOKENS))('%s, twice with one character between', async (_, make) => {
  for (const between of [',', '\n', ' ']) {
    const [a, b] = [make(), make()]
    const out = (await redactor.redact(`${a}${between}${b}${between}`)).text
    expect(leaks(out, a) || leaks(out, b), `${a}\n${b}\n${out}`).toBe(false)
  }
})

test.each([
  ['curl-auth-user', (secret: string) => `-u me:${secret}`],
  ['curl-auth-header', (secret: string) => `-H 'X-Api-Key: ${secret}'`],
])('%s finds a secret after a long body', (id, option) => {
  const secret = run(ALNUM, 20)
  const text = `curl https://host.com -d '${'{"a": 1} '.repeat(200)}' ${option(secret)}`
  const found = secretRuleFinder(file)(text).filter((range) => range[2] === id)
  expect(found.map(([start, end]) => text.slice(start, end)).join()).toContain(secret)
})

test('a curl password is redacted to its end, whatever characters it has', async () => {
  for (const mark of '+/=#!:%$~^*?,{') {
    const [a, b] = [run(ALNUM, 9), run(ALNUM, 9)]
    const out = (await redactor.redact(`curl -u ci:${a}${mark}${b} https://host.com`)).text
    expect(out).toBe('curl -u [REDACTED:curl-auth-user] https://host.com')
  }
})

test('both of two curl options are redacted', async () => {
  const [a, b] = [run(ALNUM, 16), run(ALNUM, 16)]
  const out = (await redactor.redact(`curl -u one:${a} -u two:${b} https://host.com`)).text
  expect(leaks(out, a) || leaks(out, b), out).toBe(false)
})

test.each([
  '\x1b[1;38;2;255;100;100m',
  '\x1b[38;2;255;255;255;48;2;10;10;10m',
  '\x1b[38:5:208m',
  '\x1b[2K\x1b[1G\x1b[?25h',
  '\\u{1b}[32m',
  '^[[32m',
  '\\v',
  '\\x0c',
  '\\U0001f60a',
])('a token after %j', async (before) => {
  for (const make of Object.values(TOKENS)) {
    const token = make()
    const out = (await redactor.redact(before + token)).text
    expect(leaks(out, token), out).toBe(false)
  }
})

describe('what is no secret stays', () => {
  test.each([
    'commit 4f3a9c2e11b4d8e70a5b6c7d8e9f0a1b2c3d4e5f on main',
    'trace 7d44e2f0-5f0a-4c3b-9b1e-2f6a7c8d9e01 took 12 ms',
    'set GITHUB_TOKEN to ${{ secrets.GITHUB_TOKEN }} in the workflow',
    'npm_package_devDependencies_typescript_eslint_parser is set by npm',
    'the shelf_life_of_a_long_identifier_name_is_unlimited_here',
    'sha512-k2nF0zq4x1m3Yb7Vt9Lw8Rr5Hj6Gd0Ss2Pp4Oo1Ii3Uu5Ee7Ww9Qq+Zz== in the lock file',
  ])('%s', async (text) => {
    expect((await redactor.redact(text)).text).toBe(text)
  })
})

describe('the rule file', () => {
  test('every rule has its own id, a keyword and a pattern that compiles', () => {
    expect(new Set(file.rules.map((r) => r.id)).size).toBe(file.rules.length)
    for (const rule of file.rules) {
      expect(rule.keywords.length, rule.id).toBeGreaterThan(0)
      // A text of the keyword alone makes the engine compile the rule.
      secretRuleFinder({ ...file, rules: [rule] })(rule.keywords[0]!)
    }
  })

  test('says where it is from, and the licence is beside it', () => {
    expect(file.source).toMatchObject({ name: 'betterleaks', tag: expect.stringMatching(/^v\d/) })
    const licence = readFileSync(join(import.meta.dirname, '../LICENSE-betterleaks'), 'utf8')
    expect(licence).toContain('MIT License')
    expect(licence).toContain('Zachary Rice')
  })

  test('a hostile text takes bounded time under every rule', () => {
    // 25 KiB of what a rule looks for first, over and over: what quadratic backtracking needs.
    const slow: string[] = []
    for (const rule of file.rules) {
      const find = secretRuleFinder({ ...file, rules: [rule] })
      for (const unit of [
        `${rule.keywords[0]!} `,
        `${rule.keywords[0]!}=`,
        `-${rule.keywords[0]!}1_`,
        ` ${rule.keywords[0]!} -u a:"`,
        ` ${rule.keywords[0]!} -H "X-Key: `,
      ]) {
        const started = performance.now()
        find(unit.repeat(Math.ceil((25 * 1024) / unit.length)))
        if (performance.now() - started > 1000) slow.push(rule.id)
      }
    }
    expect(slow).toEqual([])
  }, 60_000)
})

describe('portablePattern', () => {
  test.each([
    ['a class is written out', '\\w\\s', '[0-9A-Z_a-z][\\x09\\x0A\\x0C\\x0D ]'],
    ['a flag partway through holds from there on', 'a(?i)b', 'a[Bb]'],
    ['a flag ends with its group', '(?:(?i)a|b)c', '(?:[Aa]|[Bb])c'],
    ['a flag is switched off', '(?i:a(?-i:b))', '(?:[Aa](?:b))'],
    ['context has a limit and the secret none', 'x*(y+)', 'x{0,500}(y+)'],
    ['a pattern with no group is all secret', 'x+', 'x+'],
    ['assertions keep one meaning', '\\ba(?m:^|$)\\z', '(?-u:\\b)a(?:(?m:^)|(?m:$))$'],
    ['a dot stops at a line feed only', '.(?s:.)', '[^\\x0A](?:[\\s\\S])'],
    ['a name is dropped', '(?P<id>a)', '(a)'],
  ])('%s', (_, pattern, want) => {
    expect(portablePattern(pattern)).toBe(want)
  })

  test.each(['(?=a)', '\\pL', '[[:word:]]', 'a)', '(a', 'é', '(a{0,500})'])(
    'refuses %s',
    (pattern) => {
      expect(() => portablePattern(pattern)).toThrow()
    },
  )
})
