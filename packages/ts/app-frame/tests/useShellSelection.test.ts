/**
 * The selection contract, tested as a contract.
 *
 * Two rules carry it: what the subject shape is for a given selection
 * (including the one everybody gets wrong — that NO selection is the whole
 * scope, not nothing), and that a selection naming an item which has left the
 * scope stops describing it.
 */
import { beforeEach, describe, expect, test } from 'vitest'
import { registerActiveScope } from '../app/composables/useActiveScope'
import {
  clearShellSelection,
  rawShellSelection,
  selectQuery,
  selectScopeItem,
  subjectOf,
  useShellSelection,
  useShellSubject,
} from '../app/composables/useShellSelection'

const items = [
  { id: 'a', label: 'Alpha' },
  { id: 'b', label: 'Beta' },
]

beforeEach(() => {
  clearShellSelection()
  registerActiveScope(() => items)
})

describe('the subject shape is derived, never declared', () => {
  test('no selection is the whole scope', () => {
    expect(subjectOf(null)).toBe('scope')
  })

  test('an item with no path is that item', () => {
    expect(subjectOf({ scopeItem: 'a' })).toBe('scopeItem')
  })

  test('an item with a path is a file', () => {
    expect(subjectOf({ scopeItem: 'a', path: 'Notes/x.md' })).toBe('file')
  })

  test('a query is a search', () => {
    expect(subjectOf({ query: 'roadmap' })).toBe('search')
  })

  test('the same record with and without a path is two different subjects', () => {
    // The reason the shape is a function of the selection rather than a field:
    // one producer, two subjects, and no way for them to disagree.
    expect(subjectOf({ scopeItem: 'a' })).not.toBe(subjectOf({ scopeItem: 'a', path: 'x.md' }))
  })
})

describe('the store', () => {
  test('selecting an item publishes it, and clearing returns to the scope', () => {
    const selection = useShellSelection()
    const subject = useShellSubject()

    selectScopeItem('a', 'Notes/x.md')
    expect(selection.value).toEqual({ scopeItem: 'a', path: 'Notes/x.md' })
    expect(subject.value).toBe('file')

    selectScopeItem('b')
    expect(selection.value).toEqual({ scopeItem: 'b' })
    expect(subject.value).toBe('scopeItem')

    selectQuery('roadmap')
    expect(selection.value).toEqual({ query: 'roadmap' })
    expect(subject.value).toBe('search')

    clearShellSelection()
    expect(selection.value).toBeNull()
    expect(subject.value).toBe('scope')
  })

  test('the published selection is a copy, not the caller’s object', () => {
    const row = { scopeItem: 'a', path: 'Notes/x.md' }
    selectScopeItem(row.scopeItem, row.path)
    row.path = 'mutated.md'
    expect(useShellSelection().value).toEqual({ scopeItem: 'a', path: 'Notes/x.md' })
  })
})

describe('a selection that has left the scope stops describing it', () => {
  test('an item no longer in scope resolves to no selection', () => {
    const selection = useShellSelection()
    selectScopeItem('b', 'Money/aug.md')
    expect(selection.value).toEqual({ scopeItem: 'b', path: 'Money/aug.md' })

    registerActiveScope(() => [items[0]!])
    expect(selection.value, 'b is gone, so the dock stops claiming to show it').toBeNull()

    // …but the RAW selection survives, so putting `b` back puts the user back
    // where they were rather than making them re-click.
    expect(rawShellSelection()).toEqual({ scopeItem: 'b', path: 'Money/aug.md' })
    registerActiveScope(() => items)
    expect(selection.value).toEqual({ scopeItem: 'b', path: 'Money/aug.md' })
  })

  test('a host with no scope provider prunes nothing', () => {
    // A host may register no active scope (a minimal host does not). An empty
    // roster is "I have no opinion", not "nothing is in scope" — pruning
    // against it would make every selection in such a host vanish on arrival.
    registerActiveScope(null)
    selectScopeItem('anything', 'x.md')
    expect(useShellSelection().value).toEqual({ scopeItem: 'anything', path: 'x.md' })
  })

  test('a query selection is never pruned', () => {
    registerActiveScope(() => [])
    selectQuery('roadmap')
    expect(useShellSelection().value).toEqual({ query: 'roadmap' })
  })
})
