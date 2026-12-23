/**
 * The experience registry's second level, and what the strip makes of it.
 *
 * The strip REPLACES the app sidebar, so the thing worth pinning is that it is
 * not a lossy replacement: it renders from the same `contributes.nav` rows the
 * sidebar rendered, in the same order, including a module's extra rows —
 * because a strip built from module identities would silently drop them.
 */
import { afterEach, describe, expect, test } from 'vitest'
import {
  defineModule,
  moduleSubFunctions,
  registerModule,
  disposeModules,
  subFunctionRoute,
  useOwnedNav,
  type ModuleManifest,
} from '../app/composables/useContributions'
import {
  activeStripEntry,
  resolveStripModule,
  type ExperienceStripEntry,
} from '../app/composables/useExperienceStrip'

const checks = defineModule({
  id: 'checks',
  title: 'Checks',
  icon: 'i-lucide-sparkles',
  subFunctions: [
    { id: 'lint', title: 'Lint', order: 20 },
    { id: 'dashboard', title: 'Dashboard', order: 10 },
    { id: 'media', title: 'Media', order: 60, scope: { accepts: 'exactly-one' } },
  ],
  scope: { accepts: 'any', reads: ['polishLintGetScanResults'] },
  contributes: { nav: [{ label: 'Checks', to: '/apps/checks', order: 60 }] },
})

/** A module contributing TWO rows — the case a module-keyed strip would lose. */
const vaults = defineModule({
  id: 'vaults',
  title: 'Vaults',
  contributes: {
    nav: [
      { label: 'Home', to: '/apps/vaults', order: 10 },
      { label: 'Registry', to: '/apps/vaults/registry', order: 15 },
    ],
  },
})

/** A second module WITH sub-functions, so "the route's module wins" has two
 * candidates to choose between rather than one. */
const backup = defineModule({
  id: 'backup',
  title: 'Backup',
  subFunctions: [{ id: 'jobs', title: 'Jobs' }],
  contributes: { nav: [{ label: 'Backup', to: '/apps/backup', order: 20 }] },
})

describe('sub-function declarations', () => {
  afterEach(() => disposeModules())

  test('order by `order`, not by declaration sequence', () => {
    expect(moduleSubFunctions(checks).map((fn) => fn.id)).toEqual(['dashboard', 'lint', 'media'])
  })

  test('a module declaring none is a single-view module — absence is the declaration', () => {
    expect(moduleSubFunctions(vaults)).toEqual([])
    expect(moduleSubFunctions(undefined)).toEqual([])
  })

  test('a sub-function route defaults to the base route with `?fn=`', () => {
    expect(subFunctionRoute(checks, checks.subFunctions![0]!)).toBe('/apps/checks?fn=lint')
  })

  test('an explicit `to` wins, so a module can own a real route per function', () => {
    const fn = { id: 'lint', title: 'Lint', to: '/apps/checks/lint' }
    expect(subFunctionRoute(checks, fn)).toBe('/apps/checks/lint')
  })

  test('a carry rides through, with the right separator on either shape of route', () => {
    // The view's narrowing survives a tab click. One implementation of the
    // separator, so the defaulted route gets `&` and the explicit one `?`.
    const carry = { scopeItem: 'v1' }
    expect(subFunctionRoute(checks, checks.subFunctions![0]!, carry)).toBe(
      '/apps/checks?fn=lint&scopeItem=v1',
    )
    const fn = { id: 'lint', title: 'Lint', to: '/apps/checks/lint' }
    expect(subFunctionRoute(checks, fn, carry)).toBe('/apps/checks/lint?scopeItem=v1')
  })

  test('an empty carry leaves the route byte-identical', () => {
    expect(subFunctionRoute(checks, checks.subFunctions![0]!, {})).toBe(
      subFunctionRoute(checks, checks.subFunctions![0]!),
    )
  })

  test('a sub-function carries its own scope claim, overriding the module’s', () => {
    const media = moduleSubFunctions(checks).find((fn) => fn.id === 'media')!
    expect(media.scope?.accepts).toBe('exactly-one')
    expect(checks.scope?.accepts).toBe('any')
  })
})

describe('owned nav — the strip’s source', () => {
  afterEach(() => disposeModules())

  test('every nav row keeps its owner, ordered exactly as the sidebar ordered them', () => {
    registerModule(vaults)
    registerModule(checks)
    const rows = useOwnedNav().value
    expect(rows.map((r) => r.to)).toEqual(['/apps/vaults', '/apps/vaults/registry', '/apps/checks'])
    expect(rows.map((r) => r.moduleId)).toEqual(['vaults', 'vaults', 'checks'])
  })

  test('only the row that IS the module’s base route is the base row', () => {
    registerModule(vaults)
    const rows = useOwnedNav().value
    expect(rows.map((r) => r.isBase)).toEqual([true, false])
  })
})

describe('activeStripEntry', () => {
  const entry = (to: string, module?: ModuleManifest): ExperienceStripEntry => ({
    to,
    label: to,
    moduleId: module?.id ?? 'x',
    module,
    subFunctions: [],
  })

  const entries = [entry('/apps/vaults', vaults), entry('/apps/checks', checks)]

  test('matches a module’s base route', () => {
    expect(activeStripEntry(entries, '/apps/checks')?.to).toBe('/apps/checks')
  })

  test('matches a deeper route inside the module', () => {
    expect(activeStripEntry(entries, '/apps/checks/detail/1')?.to).toBe('/apps/checks')
  })

  test('a shell route matches nothing, rather than the nearest experience', () => {
    expect(activeStripEntry(entries, '/settings')).toBeUndefined()
    expect(activeStripEntry(entries, '/')).toBeUndefined()
  })

  test('a sibling route with a shared prefix does not steal the match', () => {
    expect(activeStripEntry(entries, '/apps/polishing')).toBeUndefined()
  })
})

// The `'sub-functions'` level. `resolveStripModule` is tested directly because
// `useExperienceStripEntries`, which calls it, also reads `useAppConfig` and
// `useRoute` and resolves only inside a Nuxt app.
describe('resolveStripModule — which experience the standalone strip carries', () => {
  afterEach(() => disposeModules())

  const stripEntry = (module: ModuleManifest) => ({
    moduleId: module.id,
    module,
  })

  test('the module owning the route wins, even against a declared home', () => {
    registerModule(checks)
    registerModule(backup)
    expect(
      resolveStripModule([stripEntry(checks), stripEntry(backup)], '/apps/backup', checks)?.id,
    ).toBe('backup')
  })

  test('a route whose module declares NO sub-functions falls through to the home', () => {
    registerModule(checks)
    registerModule(vaults)
    // `vaults` owns `/apps/vaults` and declares nothing, so it cannot BE the
    // axis; the declared home is what the strip should show instead of an
    // empty titlebar.
    expect(
      resolveStripModule([stripEntry(vaults), stripEntry(checks)], '/apps/vaults', checks)?.id,
    ).toBe('checks')
  })

  test('with no home declared, the first entry that HAS sub-functions is used', () => {
    registerModule(vaults)
    registerModule(checks)
    expect(
      resolveStripModule([stripEntry(vaults), stripEntry(checks)], '/settings', undefined)?.id,
    ).toBe('checks')
  })

  test('nothing declares any — undefined, so the strip falls back to the experience level', () => {
    registerModule(vaults)
    expect(resolveStripModule([stripEntry(vaults)], '/apps/vaults', undefined)).toBeUndefined()
  })

  test('a declared home that itself declares nothing does not win', () => {
    registerModule(vaults)
    registerModule(checks)
    // `vaults` is the home but is a single-view module: promoting it would put
    // an empty axis in the titlebar, so the roster scan is what answers.
    expect(
      resolveStripModule([stripEntry(vaults), stripEntry(checks)], '/settings', vaults)?.id,
    ).toBe('checks')
  })
})
