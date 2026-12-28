/**
 * The secret rules: provider keys and tokens found by their shape. The rules are data in
 * `secret-rules.json`, imported from betterleaks by `scripts/import-secret-rules.ts`; the Rust
 * twin runs the same file. This is the engine that runs them.
 *
 * For each rule: skip it unless one of its keywords is in the text, find every match of its
 * regex, take the part that is the secret, and discard the match when a test says it is none.
 */
import type { RedactionRange } from './redactor.ts'

/**
 * A reason to discard a match. `entropyBelow` and `entropyAtMost` compare the secret's Shannon
 * entropy; `matches` holds when any pattern is found in the secret or in the whole match, and
 * `matchesNone` when none is.
 */
export type SecretRuleTest =
  | { entropyBelow: number }
  | { entropyAtMost: number }
  | { of: 'secret' | 'match'; matches: string[] }
  | { of: 'secret' | 'match'; matchesNone: string[] }

/** One rule of the file. Patterns are in the shared form `scripts/re2.ts` writes. */
export interface SecretRule {
  id: string
  regex: string
  /** Lower case. The rule runs only on a text that holds one of them. */
  keywords: string[]
  /** The capture group that is the secret, 0 for the whole match. Unset: the first group that is not empty, else the match. */
  group?: number
  /** A match is no secret when any of these holds. */
  discard?: SecretRuleTest[]
}

/** `secret-rules.json`. */
export interface SecretRuleFile {
  source: { name: string; url: string; tag: string; commit: string; license: string }
  /** A secret that matches one of these is a placeholder, whatever the rule. */
  placeholders: string[]
  rules: SecretRule[]
}

/** Shannon entropy of `s`, in bits for each character. */
export function shannonEntropy(s: string): number {
  const freq = new Map<string, number>()
  for (const ch of s) freq.set(ch, (freq.get(ch) ?? 0) + 1)
  let h = 0
  for (const n of freq.values()) {
    const p = n / s.length
    h -= p * Math.log2(p)
  }
  return h
}

/** A shared pattern as a JavaScript one: three assertions are written differently here. */
function compile(pattern: string, flags: string): RegExp {
  const source = pattern
    .replaceAll('(?-u:\\b)', '\\b')
    .replaceAll('(?m:^)', '(?<![^\\n])')
    .replaceAll('(?m:$)', '(?![^\\n])')
  return new RegExp(source, flags)
}

type Discard = (secret: string, match: string) => boolean

function discardTest(test: SecretRuleTest): Discard {
  if ('entropyBelow' in test) return (secret) => shannonEntropy(secret) < test.entropyBelow
  if ('entropyAtMost' in test) return (secret) => shannonEntropy(secret) <= test.entropyAtMost
  const none = 'matchesNone' in test
  const patterns = (none ? test.matchesNone : test.matches).map((p) => compile(p, 'u'))
  return (secret, match) => {
    const text = test.of === 'secret' ? secret : match
    return patterns.some((p) => p.test(text)) !== none
  }
}

interface Compiled {
  re: RegExp
  discard: Discard[]
}

/** Finds the secrets the rules of `file` know. A rule is compiled the first time its keyword is seen. */
export function secretRuleFinder(file: SecretRuleFile): (text: string) => RedactionRange[] {
  const byKeyword = new Map<string, number[]>()
  file.rules.forEach((rule, i) => {
    for (const keyword of rule.keywords) {
      byKeyword.set(keyword, [...(byKeyword.get(keyword) ?? []), i])
    }
  })
  const placeholder = discardTest({ of: 'secret', matches: file.placeholders })
  const compiled: (Compiled | undefined)[] = []
  const rule = (i: number): Compiled =>
    (compiled[i] ??= {
      re: compile(file.rules[i]!.regex, 'dgu'),
      discard: [...(file.rules[i]!.discard ?? []).map(discardTest), placeholder],
    })

  return (text) => {
    const lower = text.toLowerCase()
    const hits = new Set<number>()
    for (const [keyword, rules] of byKeyword) {
      if (lower.includes(keyword)) for (const i of rules) hits.add(i)
    }
    const out: RedactionRange[] = []
    for (const i of [...hits].sort((a, b) => a - b)) {
      const { id, group } = file.rules[i]!
      const { re, discard } = rule(i)
      for (const m of text.matchAll(re)) {
        const at =
          group ??
          Math.max(
            0,
            m.findIndex((value, g) => g > 0 && value),
          )
        const [start, end] = m.indices?.[at] ?? [0, 0]
        if (start === end) continue
        const secret = text.slice(start, end)
        if (!discard.some((test) => test(secret, m[0]))) out.push([start, end, id])
      }
    }
    return out
  }
}
