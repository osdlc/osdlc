/**
 * Writes the inputs of the conformance suite's `secret_rules` section: one made-up sample for each
 * secret rule. `rules:import` runs this; `conformance:write` then writes what each one gives.
 *
 * A sample is written with a middle dot after every 8 characters, so that no line of the suite has
 * the shape of a key: a code host's secret scanner cannot know that these are made up.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { type SecretRuleFile, secretRuleFinder } from '../src/secret-rules.ts'
import { sampleOf, seeded } from './sample-secret.ts'

const SUITE = resolve(import.meta.dirname, '../../../conformance/agent-observe/suite.json')
const DESCRIPTION =
  "One made-up sample for each secret rule, redacted by every pass. dotted is the text with a middle dot (U+00B7) after every 8 characters: take the dots out. A case is named after its rule, whose id another rule's range may hide in the result."

/** A text in which `rule` finds a secret. */
function sampleFor(rule: SecretRuleFile['rules'][number], file: SecretRuleFile): string {
  const random = seeded(rule.id)
  const find = secretRuleFinder({ ...file, rules: [rule] })
  for (let i = 0; i < 20_000; i++) {
    const sample = sampleOf(rule.regex, random)
    // Some rules want the provider's name somewhere in the text.
    const named = rule.keywords.some((k) => sample.toLowerCase().includes(k))
    const text = named ? sample : `${rule.keywords[0]!} ${sample}`
    if (find(text).length > 0) return text
  }
  throw new Error(`${rule.id}: no sample found`)
}

const dotted = (text: string) => ({ dotted: text.replace(/[\s\S]{8}/g, '$&\u00B7') })

export function writeSecretRuleCases(file: SecretRuleFile): void {
  const suite = JSON.parse(readFileSync(SUITE, 'utf8')) as {
    sections: Record<string, { description: string; cases: unknown[] }>
  }
  suite.sections['secret_rules'] = {
    description: DESCRIPTION,
    cases: [
      ...file.rules.map((rule) => ({
        name: rule.id,
        input: dotted(sampleFor(rule, file)),
        expect: null,
      })),
      {
        name: 'a token in a terminal colour',
        input: dotted(
          `\x1b[1;38;2;255;100;100m${sampleOf('hf_[A-Za-z]{34}', seeded('colour'))}\x1b[0m`,
        ),
        expect: null,
      },
    ],
  }
  writeFileSync(SUITE, `${JSON.stringify(suite, null, 2)}\n`)
}
