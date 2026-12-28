import { describe, expect, test } from 'vitest'
import { resolve } from 'node:path'

import { checkConfigMeta, consumerProblems } from '@osdlc/config-layers'

import {
  DEFAULT_PR_UPDATE_CONFIG,
  prUpdateSection,
  prUpdateStandaloneSchema,
} from '../src/config.ts'

const PACKAGE_ROOT = resolve(import.meta.dirname, '..')
const shape = { [prUpdateSection.key]: prUpdateSection.schema }

describe('prUpdateSection', () => {
  test('carries well-formed meta and a description (structure only; the host checks the terms)', () => {
    expect(checkConfigMeta(shape)).toEqual([])
  })

  test('every consumer names a file in this package that mentions its symbol', () => {
    expect(consumerProblems(shape, PACKAGE_ROOT)).toEqual([])
  })

  test('an absent block parses to the defaults', () => {
    expect(prUpdateSection.schema.parse(undefined)).toEqual(DEFAULT_PR_UPDATE_CONFIG)
  })

  test('a typo is refused at the top level and at every nested level', () => {
    for (const block of [
      { strategi: 'merge' },
      { guards: { reviewd: 'merge' } },
      { repair: { comand: 'x' } },
      { overrides: [{ strategy: 'skip', lable: 'x' }] },
      { resolvers: [{ paths: ['a'], run: 'b', runn: 'c' }] },
    ]) {
      expect(prUpdateSection.schema.safeParse(block).success).toBe(false)
    }
  })

  test('test_command is standalone-only: the section refuses it, the standalone schema accepts it', () => {
    expect(prUpdateSection.schema.safeParse({ test_command: 'make test' }).success).toBe(false)
    expect(prUpdateStandaloneSchema.safeParse({ test_command: 'make test' }).success).toBe(true)
    expect(prUpdateStandaloneSchema.safeParse({ test_comand: 'x' }).success).toBe(false)
  })

  test('on_rebase_conflict takes repair, and max_rebase_stops defaults to 3 and must be positive', () => {
    const parsed = prUpdateSection.schema.parse({ on_rebase_conflict: 'repair' })
    expect(parsed.on_rebase_conflict).toBe('repair')
    expect(parsed.repair.max_rebase_stops).toBe(3)
    expect(parsed.repair.session).toBe('new')
    expect(prUpdateSection.schema.parse({ on_rebase_conflict: 'handoff' }).on_rebase_conflict).toBe(
      'handoff',
    )
    expect(prUpdateSection.schema.safeParse({ repair: { max_rebase_stops: 0 } }).success).toBe(
      false,
    )
  })

  test('rerere defaults to on and takes false', () => {
    expect(prUpdateSection.schema.parse({}).rerere).toBe(true)
    expect(prUpdateSection.schema.parse({ rerere: false }).rerere).toBe(false)
    expect(prUpdateSection.schema.safeParse({ rerere: 'no' }).success).toBe(false)
  })
})
