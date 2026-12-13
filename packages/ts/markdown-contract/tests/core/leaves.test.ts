import { describe, expect, test } from 'vitest'

import { ContractBuildError } from '../../src/core/grammar.js'
import { code, list, maxWords, table } from '../../src/core/leaves.js'

// leaves.ts builds a LeafSpec for each content kind. The structure plane checks the block
// against `kind`, and the content plane validates against `config`. Each case shows the kind a
// builder declares and the config it carries.

describe('content-leaf builders → LeafSpec { kind, config }', () => {
  test('table(...) declares the `table` kind and carries its column config', () => {
    const leaf = table({ columns: ['File', 'Kind'], minRows: 1 })
    expect(leaf.kind).toBe('table')
    expect(leaf.config).toEqual({ columns: ['File', 'Kind'], minRows: 1 })
  })

  test('list(...) declares the `list` kind', () => {
    const leaf = list({ everyItem: 'checkbox', minItems: 2 })
    expect(leaf.kind).toBe('list')
    expect(leaf.config).toEqual({ everyItem: 'checkbox', minItems: 2 })
  })

  test('code(...) declares the `code` kind', () => {
    const leaf = code({ lang: 'ts' })
    expect(leaf.kind).toBe('code')
    expect(leaf.config).toEqual({ lang: 'ts' })
  })

  test('maxWords(n) declares the `paragraph` kind — a maxWords leaf gates to a paragraph', () => {
    const leaf = maxWords(120)
    expect(leaf.kind).toBe('paragraph')
    expect(leaf.config).toEqual({ maxWords: 120 })
  })
})

describe('label and orNone sit on the LeafSpec, not on config', () => {
  test('each builder moves them off its options', () => {
    const t = table({ columns: ['A'], label: 'Options', orNone: true })
    expect([t.label, t.orNone, t.config]).toEqual(['Options', true, { columns: ['A'] }])
    const l = list({ minItems: 1, label: 'Sources read', orNone: ['N/A'] })
    expect([l.label, l.orNone, l.config]).toEqual(['Sources read', ['N/A'], { minItems: 1 }])
    const c = code({ lang: 'sh', label: 'Run' })
    expect([c.label, c.config]).toEqual(['Run', { lang: 'sh' }])
    const p = maxWords(5, { label: 'Summary' })
    expect([p.label, p.config]).toEqual(['Summary', { maxWords: 5 }])
    expect(Object.keys(list({}))).toEqual(['kind', 'config'])
  })

  test('a label that is empty once read throws contract/leaf-label', () => {
    for (const make of [
      () => list({ label: ':' }),
      () => table({ columns: ['A'], label: ' : ' }),
      () => code({ label: '' }),
      () => maxWords(5, { label: '  ' }),
    ]) {
      expect(make).toThrow(ContractBuildError)
      try {
        make()
      } catch (e) {
        expect((e as ContractBuildError).id).toBe('contract/leaf-label')
      }
    }
  })

  test('an empty orNone list, or a word that is empty once read, throws contract/leaf-or-none', () => {
    for (const make of [
      () => list({ orNone: [] }),
      () => list({ orNone: [''] }),
      () => table({ columns: ['A'], orNone: ['None', ' . '] }),
    ]) {
      expect(make).toThrow(ContractBuildError)
      try {
        make()
      } catch (e) {
        expect((e as ContractBuildError).id).toBe('contract/leaf-or-none')
      }
    }
    expect(list({ orNone: ['N/A.'] }).orNone).toEqual(['N/A.'])
  })
})
