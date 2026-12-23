import { expect, test } from 'vitest'

import { isComposingKey, isTextField, isUnmodified, targetOf } from '../src/index.ts'
import { body, editor, input, press } from './press.ts'

test('text fields are form fields, contenteditable, and anything inside one', () => {
  for (const tagName of ['INPUT', 'textarea', 'SELECT']) expect(isTextField({ tagName })).toBe(true)
  expect(isTextField(editor)).toBe(true)
  expect(isTextField({ tagName: 'SPAN', closest: () => ({}) })).toBe(true)
  expect(isTextField(body)).toBe(false)
  expect(isTextField(null)).toBe(false)
})

test('isUnmodified refuses every modifier', () => {
  expect(isUnmodified(press('a'))).toBe(true)
  for (const held of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey'])
    expect(isUnmodified(press('a', { [held]: true }))).toBe(false)
})

test('isComposingKey reads isComposing and key code 229', () => {
  const presses = [{ isComposing: true }, { keyCode: 229 }, { keyCode: 13 }]
  expect(presses.map((extra) => isComposingKey(press('Enter', extra)))).toEqual([true, true, false])
  // Compiles: a plain key object need not carry the optional fields.
  expect(isComposingKey({ key: 'Enter' })).toBe(false)
})

test('targetOf prefers the composed path, and falls back to the target', () => {
  expect(targetOf({ target: body, composedPath: () => [input, body] })).toBe(input)
  expect(targetOf({ target: body, composedPath: () => [] })).toBe(body)
  expect(targetOf({ target: body })).toBe(body)
  expect(targetOf({})).toBeNull()
})
