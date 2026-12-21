import { describe, expect, test } from 'vitest'
import {
  EMPTY_LAYOUT,
  activeLeaf,
  addTab,
  allLeaves,
  focusStep,
  parseLayout,
  removeSession,
  retainSessions,
  serializeLayout,
  sessionIds,
  splitActive,
} from '../src/core/layout.ts'

describe('layout', () => {
  test('tabs, splits and focus', () => {
    let s = addTab(EMPTY_LAYOUT, 'a')
    s = splitActive(s, 'right', 'b')
    s = splitActive(s, 'down', 'c')
    expect(sessionIds(s)).toEqual(['a', 'b', 'c'])
    expect(activeLeaf(s)?.sessionId).toBe('c')
    s = addTab(s, 'd')
    expect(s.tabs).toHaveLength(2)
    expect(focusStep(s, 1).activeTab).toBe(s.tabs[0]!.id)
    expect(activeLeaf(focusStep(s, 1))?.sessionId).toBe('a')
  })

  test('a tab can be added at an index, clamped to the ends', () => {
    let s = addTab(addTab(EMPTY_LAYOUT, 'a'), 'b')
    s = addTab(s, 'c', 1)
    expect(sessionIds(s)).toEqual(['a', 'c', 'b'])
    expect(activeLeaf(s)?.sessionId).toBe('c')
    expect(sessionIds(addTab(s, 'd', 99))).toEqual(['a', 'c', 'b', 'd'])
    expect(sessionIds(addTab(s, 'e', -1))).toEqual(['e', 'a', 'c', 'b'])
  })

  test('splitting with no tab opens one', () => {
    expect(allLeaves(splitActive(EMPTY_LAYOUT, 'right', 'a'))).toHaveLength(1)
  })

  test('removing a session collapses its split and drops an emptied tab', () => {
    let s = splitActive(addTab(EMPTY_LAYOUT, 'a'), 'right', 'b')
    s = removeSession(s, 'b')
    expect(s.tabs[0]!.root.kind).toBe('leaf')
    expect(removeSession(s, 'a')).toEqual({ tabs: [], activeTab: undefined })
  })

  test('survives a round trip, and malformed input is an empty layout', () => {
    const s = splitActive(addTab(EMPTY_LAYOUT, 'a'), 'down', 'b')
    expect(parseLayout(serializeLayout(s))).toEqual(s)
    expect(parseLayout('{nope')).toEqual(EMPTY_LAYOUT)
    expect(parseLayout('{"tabs":[{"id":1}]}')).toEqual(EMPTY_LAYOUT)
    expect(retainSessions(s, (id) => id === 'a').tabs[0]!.root.kind).toBe('leaf')
  })
})
