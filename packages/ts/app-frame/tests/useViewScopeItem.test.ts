/**
 * The narrowing rule, tested as a rule.
 *
 * Two branches and no third: the URL when it names something in the list, the
 * first item otherwise. Every case below is a way a third branch could sneak
 * in — an unknown id throwing, an array-valued query resolving to nothing, an
 * empty list needing a special case at every call site.
 *
 * Pure functions only, matching `useScopeCapability.test.ts`: this suite mounts
 * no components and stubs no router, so the reader and the navigation helper
 * are exercised through the two pure rules they are built out of.
 */
import { describe, expect, test } from 'vitest'
import {
  resolveViewScopeItem,
  SCOPE_ITEM_QUERY,
  scopeItemQuery,
} from '../app/composables/useViewScopeItem'
import type { ScopeItem } from '../app/composables/useScopeSelection'

const items: ScopeItem[] = [
  { id: 'a1', label: 'First' },
  { id: 'b2', label: 'Second' },
  { id: 'c3', label: 'Third' },
]

describe('resolveViewScopeItem — the URL, else the first item', () => {
  test('no query resolves to the first item, so absence needs no handling', () => {
    expect(resolveViewScopeItem(undefined, items)?.id).toBe('a1')
    expect(resolveViewScopeItem(null, items)?.id).toBe('a1')
  })

  test('a valid id resolves to that item', () => {
    expect(resolveViewScopeItem('b2', items)?.id).toBe('b2')
  })

  test('an id that left the list falls back rather than erroring', () => {
    // A link outliving the scope that produced it still opens on something
    // real. This is the same case as absence, deliberately.
    expect(resolveViewScopeItem('gone', items)?.id).toBe('a1')
  })

  test('an array-valued query keeps its first entry', () => {
    expect(resolveViewScopeItem(['c3', 'b2'], items)?.id).toBe('c3')
  })

  test('an empty list resolves to nothing — there is no item to show', () => {
    expect(resolveViewScopeItem('b2', [])).toBeUndefined()
    expect(resolveViewScopeItem(undefined, [])).toBeUndefined()
  })
})

describe('scopeItemQuery — what a selection writes', () => {
  test('selecting the default DELETES the key, so the common URL stays clean', () => {
    const next = scopeItemQuery('a1', items, { fn: 'media', [SCOPE_ITEM_QUERY]: 'c3' })
    expect(next).toEqual({ fn: 'media' })
  })

  test('selecting anything else writes it, leaving the rest of the query alone', () => {
    expect(scopeItemQuery('c3', items, { fn: 'media' })).toEqual({
      fn: 'media',
      [SCOPE_ITEM_QUERY]: 'c3',
    })
  })

  test('the key is `scopeItem` — the frame is domain-free and says so', () => {
    expect(SCOPE_ITEM_QUERY).toBe('scopeItem')
  })
})
