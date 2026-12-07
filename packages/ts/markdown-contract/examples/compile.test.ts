/**
 * Compile a YAML contract where no file may be read, such as a browser bundle:
 * `./declarative/compile` takes the contract as text or as an object already parsed.
 */
import { describe, expect, test } from 'vitest'

import {
  DeclarativeError,
  compileContractObject,
  loadContract,
} from '@osdlc/markdown-contract/declarative/compile'

const ctx = { path: 'notes/a.md' }

describe('compile without file access', () => {
  test('an object contract, already parsed from a larger file', () => {
    const c = compileContractObject({
      mcVersion: 2,
      kind: 'contract',
      body: { sections: [{ section: 'Summary' }] },
    })
    expect(c.validate('## Summary\n\nHello.\n', ctx).findings).toEqual([])
    expect(c.validate('## Other\n\nHello.\n', ctx).findings.map((f) => f.id)).toEqual([
      'structure/section-missing',
    ])
  })

  test('a contract as YAML text', () => {
    const c = loadContract(
      'mcVersion: 2\nkind: contract\nbody:\n  sections:\n    - section: Summary\n',
    )
    expect(c.validate('## Summary\n\nHello.\n', ctx).findings).toEqual([])
  })

  test('a malformed contract throws DeclarativeError', () => {
    expect(() => compileContractObject({ mcVersion: 1 })).toThrow(DeclarativeError)
  })
})
