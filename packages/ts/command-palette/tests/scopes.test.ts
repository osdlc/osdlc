import { describe, expect, test } from 'vitest'

import { activeScopeKey, scopeForPrefix, stepScope } from '../src/index.ts'

const SCOPES = [
  { key: 'all', label: 'All' },
  { key: 'records', label: 'Records', prefix: '/' },
  { key: 'commands', label: 'Commands', prefix: '>' },
]
const typed = (data: string, extra = {}) => ({
  inputType: 'insertText',
  data,
  isComposing: false,
  ...extra,
})

test('the active chip falls back to the first one', () => {
  expect(activeScopeKey(SCOPES, 'records')).toBe('records')
  expect(activeScopeKey(SCOPES, null)).toBe('all')
  expect(activeScopeKey(SCOPES, 'gone')).toBe('all')
  expect(activeScopeKey([], 'records')).toBeNull()
})

describe('scopeForPrefix', () => {
  test('a prefix typed into an empty field selects its chip', () => {
    expect(scopeForPrefix(SCOPES, 'all', typed('>'), '')).toBe('commands')
  })

  test('it is text after other text, or once its chip is active', () => {
    expect(scopeForPrefix(SCOPES, 'all', typed('/'), 'a')).toBeNull()
    expect(scopeForPrefix(SCOPES, 'records', typed('/'), '')).toBeNull()
    expect(scopeForPrefix(SCOPES, 'all', typed('x'), '')).toBeNull()
  })

  test('paste, IME composition and deletion never select a chip', () => {
    for (const extra of [
      { inputType: 'insertFromPaste' },
      { inputType: 'insertCompositionText' },
      { isComposing: true },
      { inputType: 'deleteContentBackward', data: null },
    ])
      expect(scopeForPrefix(SCOPES, 'all', typed('>', extra), '')).toBeNull()
  })
})

test('arrows step through the chips and wrap, Home and End jump, other keys do nothing', () => {
  expect(stepScope(SCOPES, 'all', 'ArrowRight')).toBe('records')
  expect(stepScope(SCOPES, 'all', 'ArrowDown')).toBe('records')
  expect(stepScope(SCOPES, 'commands', 'ArrowRight')).toBe('all')
  expect(stepScope(SCOPES, 'all', 'ArrowLeft')).toBe('commands')
  expect(stepScope(SCOPES, 'records', 'ArrowUp')).toBe('all')
  expect(stepScope(SCOPES, 'records', 'Home')).toBe('all')
  expect(stepScope(SCOPES, 'records', 'End')).toBe('commands')
  expect(stepScope(SCOPES, 'records', 'Tab')).toBeNull()
  expect(stepScope([], null, 'ArrowRight')).toBeNull()
})
