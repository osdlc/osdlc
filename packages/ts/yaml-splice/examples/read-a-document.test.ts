/**
 * Read a YAML document to a value, as the editor reads it: integers as
 * `bigint`, mappings as `Map`s in source order, and a document the family's
 * spec does not accept refused with a `kind`.
 */

import { expect, test } from 'vitest'

import { type LoadErrorKind, parseYaml, YamlLoadError, type YamlValue } from '@osdlc/yaml-splice'

test('a document reads to plain values, Maps and bigints', () => {
  const value: YamlValue = parseYaml('title: Notes\nversion: 3\nratio: 0.5\ntags: [a, b]\n')

  expect(value).toEqual(
    new Map<string, YamlValue>([
      ['title', 'Notes'],
      ['version', 3n],
      ['ratio', 0.5],
      ['tags', ['a', 'b']],
    ]),
  )
})

/** Read, or say why not. */
function why(yaml: string): LoadErrorKind | 'loads' {
  try {
    parseYaml(yaml)
    return 'loads'
  } catch (err) {
    if (!(err instanceof YamlLoadError)) throw err
    return err.kind
  }
}

test('a refused document says why', () => {
  expect(why('a: 1\n')).toBe('loads')
  expect(why('a: 1\na: 2\n')).toBe('duplicate_key')
  expect(why("1: one\n'1': also one\n")).toBe('key_collision')
  expect(why('a: [1\n')).toBe('invalid_yaml')
})
