/**
 * How a refusal reaches the caller: an `EditError` whose `code` is mirrored on
 * `name`, with a `span` in UTF-8 bytes (a BOM included) of the document the
 * refused edit ran on when the code carries one, and no `span` property
 * otherwise; and a `YamlLoadError`
 * with its `kind` from the loader.
 */
import { describe, expect, test } from 'vitest'

import { EditError, type FieldEdit, YamlLoadError, editYaml, parseYaml } from '../src/index.ts'

const enc = (s: string) => new TextEncoder().encode(s)

function thrownBy(source: Uint8Array | string, edits: FieldEdit[]): EditError {
  try {
    editYaml(typeof source === 'string' ? enc(source) : source, edits)
  } catch (err) {
    expect(err).toBeInstanceOf(EditError)
    return err as EditError
  }
  throw new Error('expected editYaml to throw')
}

function loadError(source: Uint8Array | string): YamlLoadError {
  try {
    parseYaml(source)
  } catch (err) {
    expect(err).toBeInstanceOf(YamlLoadError)
    return err as YamlLoadError
  }
  throw new Error('expected parseYaml to throw')
}

describe('an EditError', () => {
  test('mirrors its code on name, and is an Error', () => {
    const err = thrownBy('a: 1\n', [{ Rename: { from: 'nope', to: 'b' } }])
    expect(err).toBeInstanceOf(Error)
    expect(err.code).toBe('MissingKey')
    expect(err.name).toBe('MissingKey')
  })

  test('has no span property when the code carries none', () => {
    const err = thrownBy('a: 1\n', [{ Rename: { from: 'nope', to: 'b' } }])
    expect(err).not.toHaveProperty('span')
  })

  test('a span counts UTF-8 bytes, after a BOM', () => {
    // A BOM is 3 bytes and `é` 2, so the first matching key is bytes 3 to 5.
    const err = thrownBy('﻿é: 1\nÉ: 2\n', [{ Set: { key: 'é', value: 3 } }])
    expect(err.code).toBe('AmbiguousKey')
    expect(err.span).toEqual({ start: 3, end: 5 })
  })

  test('KeyConflict points at the key that is already there', () => {
    const err = thrownBy('a: 1\nb: 2\n', [{ Rename: { from: 'a', to: 'b' } }])
    expect(err.code).toBe('KeyConflict')
    expect(err.span).toEqual({ start: 5, end: 6 })
  })

  test('a span counts in the document the refused edit ran on, not the input', () => {
    // After the first edit the document is `a: longer\nb: 2\n`.
    const err = thrownBy('a: 1\nb: 2\n', [
      { Set: { key: 'a', value: 'longer' } },
      { Rename: { from: 'a', to: 'b' } },
    ])
    expect(err.code).toBe('KeyConflict')
    expect(err.span).toEqual({ start: 10, end: 11 })
  })

  test('RootNotMapping spans the document', () => {
    const err = thrownBy('- 1\n', [])
    expect(err.code).toBe('RootNotMapping')
    expect(err.span).toEqual({ start: 0, end: 4 })
  })

  test('UnsupportedDocument spans a leading directive', () => {
    const err = thrownBy('%YAML 1.2\n---\na: 1\n', [])
    expect(err.code).toBe('UnsupportedDocument')
    expect(err.span).toEqual({ start: 0, end: 9 })
  })

  test('InvalidUtf8 gives the length of the valid prefix', () => {
    const err = thrownBy(Uint8Array.from([0x61, 0x3a, 0x20, 0xff, 0x0a]), [])
    expect(err.code).toBe('InvalidUtf8')
    expect(err.message).toContain('valid up to byte 3')
  })
})

describe('a YamlLoadError', () => {
  for (const [kind, yaml] of [
    ['invalid_yaml', 'a: [1\n'],
    ['duplicate_key', 'a: 1\na: 2\n'],
    ['collection_key', '? [a]\n: 1\n'],
    ['key_collision', "1: a\n'1': b\n"],
    ['multiple_documents', 'a\n---\nb\n'],
  ] as const) {
    test(`${kind}: ${JSON.stringify(yaml)}`, () => {
      const err = loadError(yaml)
      expect(err.kind).toBe(kind)
      expect(err.name).toBe('YamlLoadError')
    })
  }

  test('invalid_utf8 for bytes that are not UTF-8', () => {
    expect(loadError(Uint8Array.from([0xff])).kind).toBe('invalid_utf8')
  })

  test('an alias expansion past the limit is invalid_yaml', () => {
    const lines = ['a0: &a0 [x, x, x, x, x, x, x, x, x, x]']
    for (let i = 1; i < 6; i++)
      lines.push(
        `a${i}: &a${i} [${Array(10)
          .fill(`*a${i - 1}`)
          .join(', ')}]`,
      )
    expect(loadError(lines.join('\n') + '\n').kind).toBe('invalid_yaml')
  })
})
