import { describe, expect, test } from 'vitest'
import { closeTab, openTab, stepTab, tabShortcut } from '../../app/utils/dsTabSet'

const overview = { key: 'overview', pinned: true }
const a = { key: 'a' }
const b = { key: 'b' }
const c = { key: 'c' }

describe('openTab', () => {
  test('appends a new tab and ignores one already open', () => {
    expect(openTab([overview], a)).toEqual([overview, a])
    expect(openTab([overview, a], a)).toEqual([overview, a])
  })
})

describe('closeTab', () => {
  test('a pinned tab cannot be closed', () => {
    const r = closeTab([overview, a], 'overview', 'overview')
    expect(r.tabs).toEqual([overview, a])
    expect(r.active).toBe('overview')
  })

  test('closing a background tab keeps the active one', () => {
    expect(closeTab([overview, a, b], 'a', 'b')).toEqual({ tabs: [overview, b], active: 'b' })
  })

  test('closing the active tab picks its right neighbour, else its left', () => {
    expect(closeTab([overview, a, b, c], 'b', 'b').active).toBe('c')
    expect(closeTab([overview, a, b], 'b', 'b').active).toBe('a')
    expect(closeTab([overview, a], 'a', 'a').active).toBe('overview')
  })

  test('an unknown key changes nothing', () => {
    expect(closeTab([overview, a], 'zz', 'a')).toEqual({ tabs: [overview, a], active: 'a' })
  })
})

describe('stepTab', () => {
  test('moves and wraps', () => {
    const tabs = [overview, a, b]
    expect(stepTab(tabs, 'overview', 1)).toBe('a')
    expect(stepTab(tabs, 'b', 1)).toBe('overview')
    expect(stepTab(tabs, 'overview', -1)).toBe('b')
  })

  test('with no active tab it starts from the end it moves toward; empty gives undefined', () => {
    expect(stepTab([overview, a], undefined, 1)).toBe('overview')
    expect(stepTab([overview, a], undefined, -1)).toBe('a')
    expect(stepTab([], 'x', 1)).toBeUndefined()
  })
})

describe('tabShortcut', () => {
  const key = (code: string, init: Partial<KeyboardEvent> = {}) => ({
    code,
    metaKey: true,
    ctrlKey: false,
    shiftKey: false,
    altKey: false,
    ...init,
  })

  test('Cmd+Shift+[ and ] switch tabs', () => {
    expect(tabShortcut(key('BracketLeft', { shiftKey: true }))).toBe('previous-tab')
    expect(tabShortcut(key('BracketRight', { shiftKey: true }))).toBe('next-tab')
  })

  test('Cmd+[ and ] go back and forward', () => {
    expect(tabShortcut(key('BracketLeft'))).toBe('back')
    expect(tabShortcut(key('BracketRight'))).toBe('forward')
  })

  test('other chords are not ours', () => {
    expect(tabShortcut(key('BracketLeft', { metaKey: false }))).toBeNull()
    expect(tabShortcut(key('BracketLeft', { altKey: true }))).toBeNull()
    expect(tabShortcut(key('KeyA'))).toBeNull()
  })
})
