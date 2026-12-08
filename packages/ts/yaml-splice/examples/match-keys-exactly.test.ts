/**
 * Keys match ignoring case by default. Pass `caseSensitive` to match them
 * exactly.
 */

import { expect, test } from 'vitest'

import { editYaml, type EditOptions } from '@osdlc/yaml-splice'

const encode = (text: string): Uint8Array => new TextEncoder().encode(text)
const decode = (bytes: Uint8Array): string => new TextDecoder().decode(bytes)

const source = encode('Title: Draft\n')

test('by default `title` edits the `Title` field', () => {
  const out = editYaml(source, [{ Set: { key: 'title', value: 'Final' } }])
  expect(decode(out.bytes)).toBe('Title: Final\n')
})

test('with caseSensitive, `title` is a field of its own', () => {
  const exact: EditOptions = { caseSensitive: true }
  const out = editYaml(source, [{ Set: { key: 'title', value: 'Final' } }], exact)
  expect(decode(out.bytes)).toBe('Title: Draft\ntitle: Final\n')
})
