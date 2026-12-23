import { describe, expect, test } from 'vitest'
import {
  SCOPE_ITEM_HUES,
  scopeItemHue,
  scopeItemInitials,
  scopeItemHueStyle,
} from '../app/utils/scopeItems'

/**
 * The scope-item hue ladder: a domain-free colour function so a second host
 * need not import  to get it. The pinned value below
 * (47) is the only pin of the hash.
 */

// The ids are spelled as opaque handles — uuids, never locations. A helper
// that quietly did path arithmetic on a handle would have nothing here to bite
// on, and a reader cannot mistake one of these for a directory.
const A = '3f1c0f22-0a4e-4f6e-9a17-8b2c4d5e6f70'
const B = '9d7e5b31-6c2a-4f88-b0d3-1e4a7c9f2b56'
const C = 'c0ffee11-2233-4455-6677-8899aabbccdd'

describe('scopeItemHue', () => {
  test('same handle, same hue, every time', () => {
    expect(scopeItemHue(A)).toBe(scopeItemHue(A))
    // Stability is the whole promise: pin the value so a change to the hash or
    // the ladder has to be a deliberate edit here, not a silent re-colouring
    // of every scope item in every screenshot.
    expect(scopeItemHue(A)).toBe(47)
  })

  test('the hue rides the id, so moving an item cannot re-colour it', () => {
    // The same item, seen at two different locations, is the same handle — and
    // therefore the same colour.
    const moved = { id: A, path: '/Volumes/backup/family' }
    const home = { id: A, path: '/home/someone/notes/family' }
    expect(scopeItemHue(moved.id)).toBe(scopeItemHue(home.id))
    // …and two items sharing a location prefix still get independent colours.
    expect(scopeItemHue(A)).not.toBe(scopeItemHue(B))
  })

  test('always lands on the ladder', () => {
    for (let i = 0; i < 200; i += 1) {
      expect(SCOPE_ITEM_HUES).toContain(scopeItemHue(`${C}-${i}`))
    }
  })

  test('different items spread across the ladder', () => {
    const seen = new Set(Array.from({ length: 60 }, (_, i) => scopeItemHue(`${B}-${i}`)))
    // Not a distribution proof — just that the hash is not degenerate.
    expect(seen.size).toBeGreaterThanOrEqual(8)
  })

  test('the ladder is 24 stops 15° apart, starting at 2', () => {
    expect(SCOPE_ITEM_HUES.length).toBe(24)
    expect(SCOPE_ITEM_HUES[0]).toBe(2)
    expect(SCOPE_ITEM_HUES[1]).toBe(17)
    // The product blue (254.1) lands on 257; see SCOPE_ITEM_HUES in app/utils/scopeItems.ts.
    expect(SCOPE_ITEM_HUES).toContain(257)
  })
})

describe('the presentation helpers the ladder now sits beside', () => {
  test('an available item paints the ramp; an unavailable one leaves it', () => {
    const on = scopeItemHueStyle({ id: A, label: 'Atlas', hue: scopeItemHue(A) }) as Record<
      string,
      string
    >
    expect(on['--ds-vault-hue']).toBe('47')
    expect(on['--ds-vault-color']).toContain('var(--ds-vault-hue)')

    const off = scopeItemHueStyle({ id: B, label: 'Vesper', available: false }) as Record<
      string,
      string
    >
    // Not a desaturated stop on the same ramp: a different token entirely.
    expect(off['--ds-vault-color']).toBe('var(--ds-vault-offline)')
  })

  test('initials are the label, not the id', () => {
    expect(scopeItemInitials({ id: A, label: 'Meadow' })).toBe('ME')
  })
})
