import { expect, test } from 'vitest'

import { isComposingKey, isUnmodified, modifiersOf } from '../src/index.ts'

const NONE = { metaKey: false, ctrlKey: false, shiftKey: false, altKey: false }

test('the modifiers an event carries', () => {
  expect(modifiersOf({ ...NONE, metaKey: true })).toEqual({
    meta: true,
    ctrl: false,
    shift: false,
    alt: false,
  })
  expect(isUnmodified(NONE)).toBe(true)
  for (const held of ['metaKey', 'ctrlKey', 'altKey', 'shiftKey'])
    expect(isUnmodified({ ...NONE, [held]: true })).toBe(false)
})

test('a key press during composition, also the one that starts it', () => {
  const presses = [{ isComposing: true }, { keyCode: 229 }, { keyCode: 13 }]
  expect(presses.map((extra) => isComposingKey({ key: 'Enter', ...extra }))).toEqual([
    true,
    true,
    false,
  ])
})
