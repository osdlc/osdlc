import { describe, expect, test } from 'vitest'
import { ref } from 'vue'
import {
  isScopeItemAvailable,
  nextScope,
  useScopeSelection,
  type ScopeItem,
} from '../app/composables/useScopeSelection'

/**
 * The scope model is pure state, so it is testable without a DOM. The two
 * invariants pinned are the ones a shell would otherwise rediscover as bugs:
 * scope never silently empties, and focus is NOT a scope of one.
 */

const items: ScopeItem[] = [
  { id: 'atlas', label: 'Atlas', hue: 212 },
  { id: 'meadow', label: 'Meadow', hue: 142, available: true },
  { id: 'vesper', label: 'Vesper', hue: 276, available: false },
]

describe('scope item availability', () => {
  test('absent `available` means available', () => {
    expect(isScopeItemAvailable(items[0]!)).toBe(true)
    expect(isScopeItemAvailable(items[1]!)).toBe(true)
    expect(isScopeItemAvailable(items[2]!)).toBe(false)
  })
})

describe('nextScope', () => {
  test('adds an absent id and removes a present one', () => {
    expect(nextScope(['a'], 'b')).toEqual(['a', 'b'])
    expect(nextScope(['a', 'b'], 'a')).toEqual(['b'])
  })

  test('refuses the last removal unless the caller opts in', () => {
    expect(nextScope(['a'], 'a')).toEqual(['a'])
    expect(nextScope(['a'], 'a', { allowEmpty: true })).toEqual([])
  })

  test('never mutates the input', () => {
    const current = ['a', 'b']
    nextScope(current, 'a')
    expect(current).toEqual(['a', 'b'])
  })
})

describe('useScopeSelection', () => {
  test('toggle drives the set and honours the no-empty rule', () => {
    const sel = useScopeSelection({ items, scope: ['atlas'] })
    sel.toggle('meadow')
    expect(sel.scope.value).toEqual(['atlas', 'meadow'])
    sel.toggle('atlas')
    expect(sel.scope.value).toEqual(['meadow'])
    sel.toggle('meadow')
    expect(sel.scope.value, 'the last item stays').toEqual(['meadow'])
  })

  test('focus is orthogonal to scope — the set survives underneath it', () => {
    const sel = useScopeSelection({ items, scope: ['atlas', 'meadow'] })
    sel.focus('meadow')
    expect(sel.scope.value, 'scope untouched by focus').toEqual(['atlas', 'meadow'])
    expect(sel.effectiveScope.value, 'focus wins for a read').toEqual(['meadow'])
    sel.clearFocus()
    expect(sel.effectiveScope.value, 'exit restores the prior scope exactly').toEqual([
      'atlas',
      'meadow',
    ])
  })

  test('unavailable items drop out of the effective scope, not out of the set', () => {
    const roster = ref<ScopeItem[]>([...items])
    const sel = useScopeSelection({ items: roster, scope: ['atlas', 'vesper'] })
    expect(sel.effectiveScope.value).toEqual(['atlas'])

    // Availability is app state and it moves: the effective list follows.
    roster.value = roster.value.map((item) =>
      item.id === 'vesper' ? { ...item, available: true } : item,
    )
    expect(sel.effectiveScope.value).toEqual(['atlas', 'vesper'])
    expect(sel.scope.value, 'the set itself never changed').toEqual(['atlas', 'vesper'])
  })

  test('an empty roster filters nothing — the store works without one', () => {
    const sel = useScopeSelection({ scope: ['anything'] })
    expect(sel.effectiveScope.value).toEqual(['anything'])
  })
})
