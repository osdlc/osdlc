/**
 * `resolve(subject, slot)` — the one query the context dock is a rendering of.
 *
 * The properties worth holding: the frame seeds NOTHING (so the public API is
 * provably the only way in), a declaration resolves on subject AND view, and a
 * manifest declaration and an imperative registration land in the same answer.
 */
import { beforeEach, describe, expect, test } from 'vitest'
import {
  allCapabilities,
  capabilityContextKey,
  capabilityMatchesView,
  registerCapability,
  resetCapabilities,
  resolveCapabilities,
  resolveLens,
  resolveStageCards,
  stageCardContext,
  LENS_CAPABILITY_SLOT,
  STAGE_CARD_CAPABILITY_SLOT,
  type CapabilityDecl,
} from '../app/composables/useCapabilities'
import { findModule, registerModule, disposeModules } from '../app/composables/useContributions'
import { deriveScopeArity } from '../app/composables/useScopeCapability'

beforeEach(() => {
  resetCapabilities()
  disposeModules()
})

describe('the frame ships no seeds', () => {
  test('an empty registry resolves to nothing for every subject', () => {
    for (const subject of ['file', 'scopeItem', 'scope', 'search'] as const) {
      expect(resolveCapabilities(subject)).toEqual([])
    }
  })
})

describe('resolution is by subject', () => {
  beforeEach(() => {
    registerCapability({ id: 'lint', title: 'Lint', subjects: ['file', 'scopeItem'], order: 10 })
    registerCapability({ id: 'info', title: 'Info', subjects: ['file'], order: 20 })
    registerCapability({ id: 'jobs', title: 'Jobs', subjects: ['scope'], order: 30 })
  })

  test('a file gets the file providers, in order', () => {
    expect(resolveCapabilities('file').map((c) => c.id)).toEqual(['lint', 'info'])
  })

  test('a scope item gets only what serves it', () => {
    expect(resolveCapabilities('scopeItem').map((c) => c.id)).toEqual(['lint'])
  })

  test('the whole scope gets its own, and none of the file ones', () => {
    expect(resolveCapabilities('scope').map((c) => c.id)).toEqual(['jobs'])
  })

  test('a subject nobody serves resolves to nothing — which is what hides the dock', () => {
    expect(resolveCapabilities('search')).toEqual([])
  })

  test('order wins over registration order', () => {
    registerCapability({ id: 'first', title: 'First', subjects: ['file'], order: 1 })
    expect(resolveCapabilities('file').map((c) => c.id)).toEqual(['first', 'lint', 'info'])
  })
})

describe('resolution is also by view', () => {
  const view = { moduleId: 'checks', subFunctionId: 'lint' }

  test('no `views` means every view', () => {
    expect(capabilityMatchesView({}, view)).toBe(true)
    expect(capabilityMatchesView({ views: [] }, view)).toBe(true)
    expect(capabilityMatchesView({}, {})).toBe(true)
  })

  test('a module id matches any of its functions', () => {
    expect(capabilityMatchesView({ views: ['checks'] }, view)).toBe(true)
    expect(capabilityMatchesView({ views: ['checks'] }, { moduleId: 'checks' })).toBe(true)
    expect(capabilityMatchesView({ views: ['checks'] }, { moduleId: 'backup' })).toBe(false)
  })

  test('a `module:fn` ref matches only that function', () => {
    expect(capabilityMatchesView({ views: ['checks:lint'] }, view)).toBe(true)
    expect(
      capabilityMatchesView(
        { views: ['checks:lint'] },
        { moduleId: 'checks', subFunctionId: 'media' },
      ),
    ).toBe(false)
    // The module matches but the function does not — this is the case a naive
    // `startsWith` would get wrong.
    expect(capabilityMatchesView({ views: ['checks:lint'] }, { moduleId: 'checks' })).toBe(false)
  })

  test('the two axes are ANDed, not ORed', () => {
    registerCapability({
      id: 'rules',
      title: 'Rules',
      subjects: ['scope'],
      views: ['checks:lint'],
    })
    // Right view, wrong subject.
    expect(resolveCapabilities('file', 'panel', view)).toEqual([])
    // Right subject, wrong view.
    expect(resolveCapabilities('scope', 'panel', { moduleId: 'checks' })).toEqual([])
    // Both.
    expect(resolveCapabilities('scope', 'panel', view).map((c) => c.id)).toEqual(['rules'])
  })
})

describe('slots', () => {
  test('a declaration defaults to the panel slot', () => {
    registerCapability({ id: 'info', title: 'Info', subjects: ['file'] })
    expect(resolveCapabilities('file', 'panel').map((c) => c.id)).toEqual(['info'])
  })

  test('a capability registered into another slot is inert in the dock', () => {
    registerCapability({
      id: 'preview',
      title: 'Preview',
      subjects: ['file'],
      slot: LENS_CAPABILITY_SLOT,
    })
    expect(resolveCapabilities('file', 'panel')).toEqual([])
    expect(resolveCapabilities('file', LENS_CAPABILITY_SLOT).map((c) => c.id)).toEqual(['preview'])
  })

  test('the same id may serve two slots', () => {
    registerCapability({ id: 'lint', title: 'Lint', subjects: ['file'] })
    registerCapability({
      id: 'lint',
      title: 'Lint',
      subjects: ['scope'],
      slot: LENS_CAPABILITY_SLOT,
    })
    expect(resolveCapabilities('file', 'panel').map((c) => c.id)).toEqual(['lint'])
    expect(resolveCapabilities('scope', LENS_CAPABILITY_SLOT).map((c) => c.id)).toEqual(['lint'])
  })
})

describe('resolving a lens', () => {
  /**
   * Exercises `resolveLens`'s by-NAME matching (see its doc comment in
   * useCapabilities.ts) across the properties below.
   */
  const lens = (id: string, over: Partial<CapabilityDecl> = {}) =>
    registerCapability({
      id,
      title: id,
      subjects: ['file'],
      slot: LENS_CAPABILITY_SLOT,
      ...over,
    })

  test('the lens whose id is the view, and nothing else', () => {
    lens('agent-pants.note')
    lens('checks.diff')
    expect(resolveLens('agent-pants.note')?.id).toBe('agent-pants.note')
    expect(resolveLens('checks.diff')?.id).toBe('checks.diff')
  })

  test('a view nobody claimed resolves to nothing — which is what keeps the fallback', () => {
    lens('agent-pants.note')
    expect(resolveLens('nobody.registered.this')).toBeUndefined()
    // A document that names no view is the ordinary case, not an error.
    expect(resolveLens(undefined)).toBeUndefined()
  })

  test('a panel of the same name is not a lens', () => {
    registerCapability({ id: 'agent-pants.note', title: 'Note', subjects: ['file'] })
    expect(resolveLens('agent-pants.note')).toBeUndefined()
  })

  test('the subject axis is not consulted — the document already named itself', () => {
    // Declares it serves a `scope`, which no document tab ever produces.
    lens('scope.only', { subjects: ['scope'] })
    expect(resolveLens('scope.only')?.id).toBe('scope.only')
  })

  test('the view axis is not consulted either, which is the whole point', () => {
    // See resolveLens's doc comment in useCapabilities.ts (the view-axis
    // bullet) for why filtering by route would defeat the query's purpose.
    registerModule({
      id: 'agent-pants',
      title: 'Agent Pants',
      provides: [
        {
          id: 'agent-pants.note',
          title: 'Note',
          subjects: ['file'],
          slot: LENS_CAPABILITY_SLOT,
          views: ['agent-pants'],
        },
      ],
    })
    expect(resolveLens('agent-pants.note')?.from).toBe('agent-pants')
  })
})

describe('manifest declarations and imperative registrations are one registry', () => {
  test('a module’s `provides` resolves without any imperative call', () => {
    registerModule({
      id: 'checks',
      title: 'Checks',
      provides: [{ id: 'checks.lint', title: 'Lint', subjects: ['file'], order: 10 }],
    })
    const resolved = resolveCapabilities('file')
    expect(resolved.map((c) => c.id)).toEqual(['checks.lint'])
    expect(resolved[0]!.from, 'the registry stamps the owner').toBe('checks')
  })

  test('the two sources sort together, not in two blocks', () => {
    registerModule({
      id: 'checks',
      title: 'Checks',
      provides: [
        { id: 'checks.lint', title: 'Lint', subjects: ['file'], order: 10 },
        { id: 'checks.links', title: 'Links', subjects: ['file'], order: 30 },
      ],
    })
    // Registered from outside the module's package, and it lands BETWEEN the
    // module's own two, which no registration sequence could produce if the
    // sources were concatenated.
    registerCapability({ id: 'shell.info', title: 'Info', subjects: ['file'], order: 20 })
    expect(resolveCapabilities('file').map((c) => c.id)).toEqual([
      'checks.lint',
      'shell.info',
      'checks.links',
    ])
  })

  test('dropping the module drops its capabilities, with no second store to clear', () => {
    registerModule({
      id: 'checks',
      title: 'Checks',
      provides: [{ id: 'checks.lint', title: 'Lint', subjects: ['file'] }],
    })
    registerCapability({ id: 'shell.info', title: 'Info', subjects: ['file'] })
    expect(allCapabilities()).toHaveLength(2)

    disposeModules()
    expect(allCapabilities().map((c) => c.id)).toEqual(['shell.info'])
  })

  test('unregistering an imperative capability removes exactly it', () => {
    registerCapability({ id: 'a', title: 'A', subjects: ['file'] })
    const dispose = registerCapability({ id: 'b', title: 'B', subjects: ['file'] })
    dispose()
    expect(resolveCapabilities('file').map((c) => c.id)).toEqual(['a'])
  })

  test('a duplicate id in the same slot is ignored, not stacked', () => {
    registerCapability({ id: 'a', title: 'First', subjects: ['file'] })
    registerCapability({ id: 'a', title: 'Second', subjects: ['file'] })
    expect(resolveCapabilities('file').map((c) => c.title)).toEqual(['First'])
  })
})

/**
 * The second slot, and the second renderer. Everything the tiling stage does
 * that is testable without mounting a component lives here; the component
 * itself (`ShellStageCards.vue`) is deliberately logic-free.
 */
describe('the stage-card slot', () => {
  const card = (id: string, extra: Partial<CapabilityDecl> = {}) => {
    registerCapability({
      id,
      title: id,
      subjects: ['scopeItem'],
      slot: STAGE_CARD_CAPABILITY_SLOT,
      ...extra,
    })
  }

  test('the two slots are two resolutions, and neither leaks into the other', () => {
    card('stage.card')
    registerCapability({ id: 'dock.panel', title: 'Dock panel', subjects: ['scopeItem'] })

    expect(resolveCapabilities('scopeItem', 'panel').map((c) => c.id)).toEqual(['dock.panel'])
    expect(resolveStageCards().map((c) => c.id)).toEqual(['stage.card'])
  })

  test('a stage card that does not serve `scopeItem` never tiles', () => {
    // A `scope` card is the OTHER arity claim — one instance handed the whole
    // scope — so it is a real registration the tiling renderer must skip
    // rather than a malformed one.
    registerCapability({
      id: 'whole.scope',
      title: 'Whole scope',
      subjects: ['scope'],
      slot: STAGE_CARD_CAPABILITY_SLOT,
    })
    expect(resolveStageCards()).toEqual([])
  })

  test('the view axis still filters — a card is inert outside the view it named', () => {
    card('stats.card', { views: ['stats'] })

    expect(resolveStageCards({ moduleId: 'stats' }).map((c) => c.id)).toEqual(['stats.card'])
    expect(resolveStageCards({ moduleId: 'checks' })).toEqual([])
    expect(resolveStageCards()).toEqual([])
  })

  test('a tile is handed its own item, and the whole scope beside it', () => {
    const scope = [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
      { id: 'c', label: 'C' },
    ]
    const view = { moduleId: 'stats' }
    const context = stageCardContext(scope[1]!, scope, view)

    expect(context).toEqual({
      subject: 'scopeItem',
      selection: { scopeItem: 'b' },
      scope,
      view,
    })
    // Carried through, not rebuilt: a tile knows what else is in scope, and
    // that is the same array every other tile and the dock were given.
    expect(context.scope).toBe(scope)
  })

  test('an imperative card renders, and still cannot widen a module’s claim', () => {
    registerModule({ id: 'outside', title: 'Outside' })
    // Exactly what the host's shell binding does for `shell.info`: registered
    // from outside every module's package.
    card('shell.stage')

    // It RENDERS. Rendering what the registry holds is what this query is for.
    expect(resolveStageCards().map((c) => c.id)).toEqual(['shell.stage'])
    // It does not DECLARE. The arity reads the module's own `provides`, which
    // is empty — so the layout's tiling gate stays shut on `outside`, and a
    // runtime registration cannot open it from outside the manifest.
    const module = findModule('outside')
    expect(deriveScopeArity(module?.scope, module?.provides)).toBe('exactly-one')
  })
})

describe('capabilityContextKey', () => {
  const scope = [
    { id: 'v1', label: 'One' },
    { id: 'v2', label: 'Two' },
  ]
  const base = stageCardContext(scope[0]!, scope, { moduleId: 'notes' })

  test('equal contexts give equal keys, and every input changes it', () => {
    expect(capabilityContextKey({ ...base })).toBe(capabilityContextKey(base))
    const variants = [
      { ...base, selection: { scopeItem: 'v1', path: 'a.md' }, subject: 'file' as const },
      { ...base, selection: { scopeItem: 'v1', path: 'b.md' }, subject: 'file' as const },
      { ...base, selection: { query: 'invoice' }, subject: 'search' as const },
      { ...base, selection: null, subject: 'scope' as const },
      { ...base, view: { moduleId: 'notes', subFunctionId: 'outline' } },
      { ...base, scope: [scope[0]!] },
      // The rest of a scope item is input too: a card that failed on a label
      // or an unavailable item is tried again when that changes.
      { ...base, scope: [{ id: 'v1', label: 'Renamed' }, scope[1]!] },
      { ...base, scope: [{ id: 'v1', label: 'One', hue: 200 }, scope[1]!] },
      { ...base, scope: [{ id: 'v1', label: 'One', available: false }, scope[1]!] },
      // A scope item with no path is not the same input as one with an empty path.
      { ...base, selection: { scopeItem: 'v1', path: '' } },
    ]
    const keys = new Set([base, ...variants].map(capabilityContextKey))
    expect(keys.size).toBe(variants.length + 1)
  })

  test('a host value that does not serialise cannot break or blur the key', () => {
    // Off-type, but a host can still hand one over. A Map serialises as `{}`
    // and a cycle throws under JSON.stringify of the whole selection.
    const cyclic: Record<string, unknown> = { scopeItem: 'v1', path: 'a.md' }
    cyclic.self = cyclic
    cyclic.extra = new Map([['k', 1]])
    const ctx = { ...base, selection: cyclic as never, subject: 'file' as const }
    expect(() => capabilityContextKey(ctx)).not.toThrow()
    expect(capabilityContextKey(ctx)).toContain('a.md')
  })
})
