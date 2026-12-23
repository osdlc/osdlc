/**
 * The page-scoped chrome override: the merge is an OR over claims, and a
 * claim follows its source and is dropped when its scope is disposed. A
 * module's `layout` is one more claim, keyed on the route.
 */
import { afterEach, describe, expect, test } from 'vitest'
import { effectScope, nextTick, ref } from 'vue'
import {
  defineModule,
  moduleLayout,
  registerModule,
  disposeModules,
} from '../app/composables/useContributions'
import {
  NO_SHELL_CHROME_OVERRIDE,
  OWN_LAYOUT_OVERRIDE,
  claimShellChromeOverrideIn,
  layoutChromeOverride,
  mergeShellChromeOverrides,
  routeLayoutOverride,
  type ShellChromeOverrideClaims,
} from '../app/composables/useShellChromeOverride'

const none = { ...NO_SHELL_CHROME_OVERRIDE }
const merged = (claims: { value: ShellChromeOverrideClaims }) =>
  mergeShellChromeOverrides(Object.values(claims.value))

describe('mergeShellChromeOverrides', () => {
  test('no claims hides nothing', () => {
    expect(mergeShellChromeOverrides([])).toEqual(none)
  })

  test('no claims keeps every region, including the window-owning ones', () => {
    expect(none).toEqual({
      hideScope: false,
      hideBrowse: false,
      hideStrip: false,
      hideTitlebarLeading: false,
      hideTitlebar: false,
      hideAux: false,
      hideStatusbar: false,
      hideDocumentTabs: false,
      hidePanels: false,
    })
  })

  test('hideDocumentTabs merges like the others', () => {
    expect(mergeShellChromeOverrides([{ hideDocumentTabs: true }, {}]).hideDocumentTabs).toBe(true)
  })

  test('hideTitlebarLeading merges like the others', () => {
    expect(mergeShellChromeOverrides([{}, { hideTitlebarLeading: true }]).hideTitlebarLeading).toBe(
      true,
    )
  })

  test('the window claims merge like the others', () => {
    const out = mergeShellChromeOverrides([
      { hideTitlebar: true },
      { hideAux: true, hideStatusbar: true },
      { hidePanels: true, hideTitlebar: false },
    ])
    expect(out).toEqual({
      ...none,
      hideTitlebar: true,
      hideAux: true,
      hideStatusbar: true,
      hidePanels: true,
    })
  })

  test('each flag is the OR of every claim', () => {
    expect(
      mergeShellChromeOverrides([{ hideScope: true }, { hideStrip: true, hideScope: false }, {}]),
    ).toEqual({ ...none, hideScope: true, hideStrip: true })
  })
})

describe('claimShellChromeOverrideIn', () => {
  test('a claim applies at once and is released on scope dispose', () => {
    const claims = ref<ShellChromeOverrideClaims>({})
    const scope = effectScope()
    scope.run(() => claimShellChromeOverrideIn(claims, { hideScope: true, hideBrowse: true }))
    expect(merged(claims)).toEqual({ ...none, hideScope: true, hideBrowse: true })
    scope.stop()
    expect(merged(claims)).toEqual(none)
    expect(Object.keys(claims.value)).toHaveLength(0)
  })

  test('a reactive source updates its claim', async () => {
    const claims = ref<ShellChromeOverrideClaims>({})
    const on = ref(false)
    const scope = effectScope()
    scope.run(() => claimShellChromeOverrideIn(claims, () => ({ hideStrip: on.value })))
    expect(merged(claims)).toEqual(none)
    on.value = true
    await nextTick()
    expect(merged(claims).hideStrip).toBe(true)
    on.value = false
    await nextTick()
    expect(merged(claims)).toEqual(none)
    scope.stop()
  })

  test('releasing one claim leaves the others in force', () => {
    const claims = ref<ShellChromeOverrideClaims>({})
    const a = effectScope()
    const b = effectScope()
    a.run(() => claimShellChromeOverrideIn(claims, { hideScope: true }))
    b.run(() => claimShellChromeOverrideIn(claims, { hideScope: true, hideStrip: true }))
    b.stop()
    expect(merged(claims)).toEqual({ ...none, hideScope: true })
    a.stop()
    expect(merged(claims)).toEqual(none)
  })
})

describe('module layout', () => {
  afterEach(() => disposeModules())

  const own = defineModule({ id: 'own', title: 'Own', layout: 'own' })
  const shell = defineModule({ id: 'plain', title: 'Plain' })

  test('a module that declares nothing keeps the shell layout', () => {
    expect(moduleLayout(shell)).toBe('shell')
    expect(moduleLayout(undefined)).toBe('shell')
    expect(moduleLayout(own)).toBe('own')
  })

  test('`shell` claims nothing', () => {
    expect(mergeShellChromeOverrides([layoutChromeOverride('shell')])).toEqual(none)
  })

  test('`own` hands over the scope, browse and strip regions, and nothing else', () => {
    expect(mergeShellChromeOverrides([layoutChromeOverride('own')])).toEqual({
      ...none,
      hideScope: true,
      hideBrowse: true,
      hideStrip: true,
    })
    expect(OWN_LAYOUT_OVERRIDE.hideTitlebar).toBeUndefined()
  })

  test('the route decides: an own module on its route, the shell everywhere else', () => {
    registerModule(own)
    registerModule(shell)
    expect(routeLayoutOverride('/apps/own')).toEqual(OWN_LAYOUT_OVERRIDE)
    expect(routeLayoutOverride('/apps/own/deeper')).toEqual(OWN_LAYOUT_OVERRIDE)
    expect(routeLayoutOverride('/apps/plain')).toEqual({})
    expect(routeLayoutOverride('/')).toEqual({})
    expect(routeLayoutOverride('/settings')).toEqual({})
  })

  test("switching modules and back restores each module's regions", () => {
    registerModule(own)
    registerModule(shell)
    const claims = [{ hideTitlebar: true }]
    const at = (path: string) => mergeShellChromeOverrides([...claims, routeLayoutOverride(path)])
    const inOwn = at('/apps/own')
    expect(at('/apps/plain')).toEqual({ ...none, hideTitlebar: true })
    expect(at('/apps/own')).toEqual(inOwn)
    expect(inOwn).toEqual({
      ...none,
      hideScope: true,
      hideBrowse: true,
      hideStrip: true,
      hideTitlebar: true,
    })
  })

  test('a page claim adds to an own layout; it cannot take a region back', () => {
    expect(
      mergeShellChromeOverrides([{ hideScope: false, hideAux: true }, layoutChromeOverride('own')]),
    ).toEqual({ ...none, hideScope: true, hideBrowse: true, hideStrip: true, hideAux: true })
  })
})
