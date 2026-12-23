/**
 * What a tab click keeps.
 *
 * The strip owns `?fn=`; everything else on the route belongs to the module.
 * A destination rebuilt from `fn` alone silently resets a module's whole view
 * — the case this suite exists to pin. Pure functions only, matching
 * `useViewScopeItem.test.ts`: no component is mounted and no router is stubbed.
 */
import { describe, expect, test } from 'vitest'
import { carriedModuleQuery, SUB_FUNCTION_QUERY } from '../app/composables/useSubFunction'
import {
  defineModule,
  moduleSubFunctions,
  subFunctionRoute,
} from '../app/composables/useContributions'

const checks = defineModule({
  id: 'checks',
  title: 'Checks',
  subFunctions: [
    { id: 'dashboard', title: 'Dashboard', order: 10 },
    { id: 'lint', title: 'Lint', order: 20 },
  ],
  contributes: { nav: [{ label: 'Checks', to: '/apps/checks', order: 60 }] },
})

describe('carriedModuleQuery — what rides through a tab switch', () => {
  test('the key naming the sub-function is dropped; the destination supplies its own', () => {
    expect(carriedModuleQuery({ query: { [SUB_FUNCTION_QUERY]: 'lint' } })).toEqual({})
  })

  test("a module's own keys ride through, not just the narrowing", () => {
    // Carrying only `scopeItem` drops every other key a module owns on each tab click.
    expect(
      carriedModuleQuery({
        query: { fn: 'nested', scopeItem: 'b2', 'prune.minFanIn': '3', external: '1' },
      }),
    ).toEqual({ scopeItem: 'b2', 'prune.minFanIn': '3', external: '1' })
  })

  test('an array-valued key carries its first entry', () => {
    expect(carriedModuleQuery({ query: { pane: ['left', 'right'] } })).toEqual({ pane: 'left' })
  })

  test('a valueless key keeps its presence rather than vanishing', () => {
    expect(carriedModuleQuery({ query: { debug: null } })).toEqual({ debug: '' })
  })

  test('an empty route carries nothing, leaving the destination byte-identical', () => {
    const fn = moduleSubFunctions(checks)[0]!
    expect(subFunctionRoute(checks, fn, carriedModuleQuery({ query: {} }))).toBe(
      subFunctionRoute(checks, fn),
    )
  })
})

describe('the destination a tab click navigates to', () => {
  test('switching function keeps the rest of the query and rewrites only `fn`', () => {
    const route = { query: { fn: 'dashboard', 'prune.minFanIn': '3', scopeItem: 'b2' } }
    const lint = moduleSubFunctions(checks).find((fn) => fn.id === 'lint')!
    const to = subFunctionRoute(checks, lint, carriedModuleQuery(route))
    const params = new URLSearchParams(to.slice(to.indexOf('?') + 1))
    expect(params.getAll('fn')).toEqual(['lint'])
    expect(params.get('prune.minFanIn')).toBe('3')
    expect(params.get('scopeItem')).toBe('b2')
  })
})
