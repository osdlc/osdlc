/**
 * The experience-facing projection, tested as a projection: every field of
 * `ViewScope` restates a fact the capability resolution settled, so each case
 * fixes one side — the declaration, the probe, the items, the request — and
 * asserts what a view would branch on.
 */
import { describe, expect, test } from 'vitest'
import { resolveScopeDecl, type ScopeProbe } from '../app/composables/useScopeCapability'
import type { ScopeDecl } from '../app/composables/useContributions'
import type { ScopeItem } from '../app/composables/useScopeSelection'
import { resolveViewScope } from '../app/composables/useViewScope'

const a: ScopeItem = { id: 'a', label: 'Alpha' }
const b: ScopeItem = { id: 'b', label: 'Beta' }
const items: readonly ScopeItem[] = [a, b]

/** Probe by read-id prefix: `scoped*` is capable, `no*` incapable, the rest unknown. */
const probe: ScopeProbe = (readId) => {
  if (readId.startsWith('scoped')) return true
  if (readId.startsWith('no')) return false
  return undefined
}

const at = { moduleId: 'm' }

/** Resolve a declaration the way `useViewScope` does, without a registry. */
const capabilityOf = (decl: ScopeDecl | undefined, p: ScopeProbe | null = probe) =>
  resolveScopeDecl(decl, p, at)

describe('arity is a pass-through of the resolved capability', () => {
  test('the §9 property: only the probe flips, and the arity moves with it', () => {
    const decl: ScopeDecl = { accepts: 'any', reads: ['getThing'] }
    const narrowed = resolveViewScope(
      capabilityOf(decl, () => false),
      items,
    )
    const widened = resolveViewScope(
      capabilityOf(decl, () => true),
      items,
    )
    expect(narrowed.arity).toBe('exactly-one')
    expect(widened.arity).toBe('any')
    expect(narrowed.arity).not.toBe(widened.arity)
  })
})

describe('spansMany — several at once, only where the arity allows it', () => {
  const union: ScopeDecl = { accepts: 'any', reads: ['scopedRead'] }
  const compare: ScopeDecl = { accepts: 'one-tiled', reads: ['scopedRead'] }

  test('an `any` view over two items spans', () => {
    expect(resolveViewScope(capabilityOf(union), items).spansMany).toBe(true)
  })

  test('a `one-tiled` view over two items spans — it shows every item, tiled', () => {
    const view = resolveViewScope(capabilityOf(compare), items)
    expect(view.arity).toBe('one-tiled')
    expect(view.spansMany).toBe(true)
  })

  test('an `exactly-one` view never spans, even with two items — the picker negative', () => {
    const view = resolveViewScope(capabilityOf({ accepts: 'exactly-one' }), items)
    expect(view.arity).toBe('exactly-one')
    expect(view.spansMany).toBe(false)
  })

  test('one item spans nothing, whatever the arity', () => {
    expect(resolveViewScope(capabilityOf(union), [a]).spansMany).toBe(false)
    expect(resolveViewScope(capabilityOf(union), []).spansMany).toBe(false)
  })
})

describe('narrowed — the shared resolver, called rather than restated', () => {
  const capability = capabilityOf({ accepts: 'any', reads: ['scopedRead'] })

  test('a requested id in the list wins', () => {
    expect(resolveViewScope(capability, items, 'b').narrowed).toBe(b)
  })

  test('no request falls back to the first item', () => {
    expect(resolveViewScope(capability, items).narrowed).toBe(a)
  })

  test('an unknown id falls back the same way — a link outliving its scope still opens', () => {
    expect(resolveViewScope(capability, items, 'gone').narrowed).toBe(a)
  })

  test('an empty scope narrows to null', () => {
    expect(resolveViewScope(capability, [], 'a').narrowed).toBeNull()
  })

  test('resolved whatever the arity — a spanning view still has a designated item', () => {
    expect(resolveViewScope(capability, items, 'b').spansMany).toBe(true)
    expect(resolveViewScope(capability, items, 'b').narrowed).toBe(b)
  })
})

describe("readsHostDefault — the banner's own blocking test", () => {
  test('true when every declared read blocks', () => {
    const capability = capabilityOf({ accepts: 'any', reads: ['noHandleA', 'noHandleB'] })
    expect(resolveViewScope(capability, items).readsHostDefault).toBe(true)
  })

  test('true when a single read blocks beside an ungraded one — the mixed case', () => {
    const capability = capabilityOf({ accepts: 'any', reads: ['noHandle', 'mystery'] })
    expect(resolveViewScope(capability, items).readsHostDefault).toBe(true)
  })

  test('false for a declaration with no reads at all', () => {
    expect(
      resolveViewScope(capabilityOf({ accepts: 'any', reads: [] }), items).readsHostDefault,
    ).toBe(false)
    expect(resolveViewScope(capabilityOf(undefined), items).readsHostDefault).toBe(false)
  })

  test('false when every read carries a scope', () => {
    const capability = capabilityOf({ accepts: 'any', reads: ['scopedA', 'scopedB'] })
    expect(resolveViewScope(capability, items).readsHostDefault).toBe(false)
  })
})

describe('items — the list handed in, untouched', () => {
  test('the projection consults nothing but the list it was given', () => {
    const view = resolveViewScope(capabilityOf({ accepts: 'any', reads: ['scopedRead'] }), items)
    expect(view.items).toBe(items)
  })
})
