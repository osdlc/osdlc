/**
 * The honesty rule, tested as a rule.
 *
 * The one property everything else rests on: **reality narrows a claim; a
 * claim never widens reality.** Every case below is a way that could go
 * wrong — an over-claim that must be caught, an under-claim that must be left
 * alone, an unknown that must not be mistaken for either.
 */
import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import {
  deriveScopeArity,
  resolveScopeCapability,
  resolveScopeDecl,
  scopeIsHonoured,
  scopeNoticeSource,
  setScopeProbe,
  useScopeCapabilityViolations,
  useScopeKindContradictions,
  type ScopeProbe,
} from '../app/composables/useScopeCapability'
import {
  allCapabilities,
  registerCapability,
  resetCapabilities,
  STAGE_CARD_CAPABILITY_SLOT,
  type CapabilityDecl,
} from '../app/composables/useCapabilities'
import {
  findModule,
  registerModule,
  disposeModules,
  type ScopeDecl,
} from '../app/composables/useContributions'

// A few cases below have to go through a registry rather than a bare
// declaration — the imperative-registration negative, because the registry is
// the seam being disproved, and the sub-function cases, because a raw decl has
// no sub-function to override it. These stop them leaking into the pure ones.
beforeEach(() => {
  disposeModules()
  resetCapabilities()
})

/** Probe over a fixed roster: `scoped*` reads are capable, `no*` incapable, the rest unknown. */
const probe: ScopeProbe = (readId) => {
  if (readId.startsWith('scoped')) return true
  if (readId.startsWith('no')) return false
  return undefined
}

const at = (moduleId = 'm', subFunctionId?: string) => ({ moduleId, subFunctionId })

describe('the default is exactly-one, by absence', () => {
  test('a module that declares nothing is exactly-one and honest', () => {
    const resolved = resolveScopeDecl(undefined, probe, at())
    expect(resolved.claimed).toBe('exactly-one')
    expect(resolved.arity).toBe('exactly-one')
    expect(resolved.honest).toBe(true)
    // `exactly-one` claims nothing a read could contradict, so it needs no proof.
    expect(resolved.verified).toBe(true)
  })
})

describe('reality demotes a claim', () => {
  const overclaim: ScopeDecl = { accepts: 'any', reads: ['scopedOne', 'noPathHere'] }

  test('an `any` claim over an incapable read resolves to exactly-one', () => {
    const resolved = resolveScopeDecl(overclaim, probe, at('checks'))
    expect(resolved.claimed).toBe('any')
    expect(resolved.permitted).toBe('exactly-one')
    expect(resolved.arity).toBe('exactly-one')
  })

  test('and is reported as a violation, naming the read that blocked it', () => {
    const resolved = resolveScopeDecl(overclaim, probe, at('checks'))
    expect(resolved.honest).toBe(false)
    expect(resolved.blocking).toEqual(['noPathHere'])
  })

  test('one incapable read is enough — a partial capability is not a capability', () => {
    const many: ScopeDecl = {
      accepts: 'any',
      reads: ['scopedA', 'scopedB', 'scopedC', 'noPath'],
    }
    const resolved = resolveScopeDecl(many, probe, at())
    expect(resolved.arity).toBe('exactly-one')
  })
})

describe('a claim never promotes reality', () => {
  test('exactly-one stays exactly-one even when every read could carry a scope', () => {
    const under: ScopeDecl = { accepts: 'exactly-one', reads: ['scopedA', 'scopedB'] }
    const resolved = resolveScopeDecl(under, probe, at())
    expect(resolved.arity).toBe('exactly-one')
    // Under-claiming is a choice a module is allowed to make, so it is honest.
    expect(resolved.honest).toBe(true)
  })
})

describe('unknown is a third answer, not a soft no', () => {
  test('an undecidable read leaves the claim standing but unverified', () => {
    const decl: ScopeDecl = { accepts: 'any', reads: ['scopedA', 'mysteryRead'] }
    const resolved = resolveScopeDecl(decl, probe, at())
    expect(resolved.arity).toBe('any')
    expect(resolved.honest).toBe(true)
    expect(resolved.verified).toBe(false)
    expect(resolved.unverified).toEqual(['mysteryRead'])
  })

  test('a multi-item claim with no reads at all is unverifiable and says so', () => {
    const resolved = resolveScopeDecl({ accepts: 'any' }, probe, at())
    expect(resolved.verified).toBe(false)
    expect(resolved.unverified).toEqual(['<no reads declared>'])
    // Unverifiable is not a violation — nobody checked, nobody was caught.
    expect(resolved.honest).toBe(true)
  })

  test('with no probe installed nothing is derived and nothing is verified', () => {
    const decl: ScopeDecl = { accepts: 'any', reads: ['scopedA'] }
    const resolved = resolveScopeDecl(decl, null, at())
    expect(resolved.arity).toBe('any')
    expect(resolved.verified).toBe(false)
  })
})

describe('a verified claim survives intact', () => {
  test('`any` over capable reads stays `any` and is verified', () => {
    const decl: ScopeDecl = { accepts: 'any', reads: ['scopedA', 'scopedB'] }
    const resolved = resolveScopeDecl(decl, probe, at('checks'))
    expect(resolved.arity).toBe('any')
    expect(resolved.verified).toBe(true)
    expect(resolved.honest).toBe(true)
    expect(resolved.blocking).toEqual([])
  })
})

describe('scopeIsHonoured', () => {
  const one = resolveScopeDecl(undefined, probe, at())
  // The tiled case, from the source that really produces it: a stage card
  // over `scopeItem`. A declared `accepts: 'one-tiled'` resolves the same
  // arity, and is asserted beside it so the fallback's equivalence is visible
  // here too.
  const tiled = resolveScopeDecl({ reads: ['scopedA'] }, probe, {
    ...at(),
    provides: [
      { id: 'card', title: 'Card', slot: STAGE_CARD_CAPABILITY_SLOT, subjects: ['scopeItem'] },
    ],
  })
  const declaredTiled = resolveScopeDecl({ accepts: 'one-tiled', reads: ['scopedA'] }, probe, at())

  test('a scope of one is always honoured, whatever the arity', () => {
    expect(scopeIsHonoured(one, 1)).toBe(true)
    expect(scopeIsHonoured(one, 0)).toBe(true)
  })

  test('only exactly-one drops items — a tiled surface shows them all', () => {
    expect(scopeIsHonoured(one, 3)).toBe(false)
    expect(tiled.arity).toBe('one-tiled')
    expect(scopeIsHonoured(tiled, 3)).toBe(true)
    expect(declaredTiled.arity).toBe('one-tiled')
    expect(scopeIsHonoured(declaredTiled, 3)).toBe(true)
  })

  test('a narrowed claim is judged on the narrowing, not on the claim', () => {
    const narrowed = resolveScopeDecl({ accepts: 'any', reads: ['noPath'] }, probe, at())
    expect(scopeIsHonoured(narrowed, 3)).toBe(false)
  })
})

describe('the note travels to the UI', () => {
  test('a host-authored note is carried through', () => {
    const decl: ScopeDecl = { note: 'the scanner takes no path yet' }
    expect(resolveScopeDecl(decl, probe, at()).note).toBe('the scanner takes no path yet')
  })
})

/**
 * Which item the notice can honestly name — derived from the probe, not
 * declared. The whole point of the rule is that nothing has to be maintained by
 * hand for it to stay true.
 */
describe('scopeNoticeSource — which statement the notice can make', () => {
  const item = { id: 'a1', label: 'First' }

  test('nothing blocking ⇒ `narrowed`: the view really did key on one item', () => {
    const capability = resolveScopeDecl({ reads: ['scopedA'] }, probe, at())
    expect(capability.blocking).toEqual([])
    expect(scopeNoticeSource(capability, null)).toBe('narrowed')
    expect(scopeNoticeSource(capability, item)).toBe('narrowed')
  })

  test('a blocking read plus a named fallback ⇒ `host`', () => {
    const capability = resolveScopeDecl({ reads: ['noPath'] }, probe, at())
    expect(scopeNoticeSource(capability, item)).toBe('host')
  })

  test('a blocking read and NO provider ⇒ `unknown`, which is today’s wording', () => {
    // Asserted only here: this suite mounts no components, and the host's
    // plugin registers the fallback provider unconditionally, so no e2e can
    // reach the branch. A host that registers none keeps the statement that
    // names no item.
    const capability = resolveScopeDecl({ reads: ['noPath'] }, probe, at())
    expect(capability.blocking).toEqual(['noPath'])
    expect(scopeNoticeSource(capability, null)).toBe('unknown')
  })

  test('one incapable read beside an ungraded one is still `host`', () => {
    // Why `blocking.length > 0` and not "every read is incapable": see
    // scopeNoticeSource in ../app/composables/useScopeCapability.ts.
    const mixed = resolveScopeDecl({ reads: ['noPath', 'ungraded'] }, probe, at())
    expect(mixed.reads.map((r) => r.capable)).toEqual([false, undefined])
    expect(scopeNoticeSource(mixed, item)).toBe('host')
  })
})

/**
 * The `kind` axis: whether the scope is a dimension for this surface at all.
 *
 * Hand-declared, because no probe can rule on it, and orthogonal to everything
 * above — it says nothing about arity, and arity says nothing about it. Its
 * one rule is one-directional, which is what most of these guard.
 */
describe('kind — whether the scope is a dimension here at all', () => {
  test('absence resolves to `scoped`, and changes nothing else', () => {
    const absent = resolveScopeDecl(undefined, probe, at())
    expect(absent.kind).toBe('scoped')
    expect(absent.contradictions).toEqual([])
    expect(absent.claimed).toBe('exactly-one')
    expect(absent.arity).toBe('exactly-one')
    expect(absent.honest).toBe(true)
    expect(absent.verified).toBe(true)
  })

  test('`independent` and `manages` round-trip', () => {
    expect(resolveScopeDecl({ kind: 'independent' }, probe, at()).kind).toBe('independent')
    expect(resolveScopeDecl({ kind: 'manages' }, probe, at()).kind).toBe('manages')
  })

  test('`independent` beside reads is a contradiction, and names them', () => {
    const resolved = resolveScopeDecl({ kind: 'independent', reads: ['x'] }, probe, at())
    expect(resolved.contradictions).toEqual(['x'])
  })

  test('and the rule is one-directional — a manager reads its roster from somewhere', () => {
    expect(resolveScopeDecl({ kind: 'independent' }, probe, at()).contradictions).toEqual([])
    expect(resolveScopeDecl({ kind: 'manages', reads: ['x'] }, probe, at()).contradictions).toEqual(
      [],
    )
  })

  test('the rule is about DECLARING reads, not about the probe`s verdict on them', () => {
    // `scopedA` is capable and `noPath` is not. Neither verdict is the point:
    // a surface off the axis has no business naming either.
    expect(
      resolveScopeDecl({ kind: 'independent', reads: ['scopedA'] }, probe, at()).contradictions,
    ).toEqual(['scopedA'])
    expect(
      resolveScopeDecl({ kind: 'independent', reads: ['noPath'] }, probe, at()).contradictions,
    ).toEqual(['noPath'])
  })

  test('a contradiction is not a demotion — `honest` and `arity` are untouched', () => {
    // Reality narrows an ARITY claim; it has no opinion about whether a
    // surface is on the axis, so neither verdict may bleed into the other.
    const contradictory = resolveScopeDecl(
      { kind: 'independent', accepts: 'any', reads: ['scopedA'] },
      probe,
      at(),
    )
    expect(contradictory.honest).toBe(true)
    expect(contradictory.arity).toBe('any')

    const demoted = resolveScopeDecl({ accepts: 'any', reads: ['noPath'] }, probe, at())
    expect(demoted.honest).toBe(false)
    expect(demoted.contradictions).toEqual([])
  })

  test('a module`s kind survives a sub-function`s own scope block', () => {
    // `kind` is a fact about the experience, not about one of its tabs, so a
    // tab declaring its own arity cannot quietly put the view back on the axis.
    registerModule({
      id: 'registry',
      title: 'Registry',
      scope: { kind: 'independent' },
      subFunctions: [
        { id: 'running', title: 'Running', scope: { accepts: 'any', reads: ['scopedA'] } },
      ],
    })
    const resolved = resolveScopeCapability(findModule('registry'), 'running')
    expect(resolved.kind).toBe('independent')
    // Only `kind` is inherited — the tab's own arity claim still applies.
    expect(resolved.arity).toBe('any')
    expect(resolved.contradictions).toEqual(['scopedA'])
  })

  test('and a sub-function may declare a kind where the module declared none', () => {
    registerModule({
      id: 'quiet',
      title: 'Quiet',
      subFunctions: [{ id: 'roster', title: 'Roster', scope: { kind: 'manages' } }],
    })
    expect(resolveScopeCapability(findModule('quiet'), 'roster').kind).toBe('manages')
  })
})

/**
 * Two defects, two accessors. A host reports each with its own message
 * (a host: a dev-mode warning), so a row in the wrong list would misdescribe
 * the fix.
 */
describe('an over-claim and a contradiction are reported separately', () => {
  // These accessors resolve through the INSTALLED probe rather than a passed
  // one, so this block installs it and takes it back.
  beforeEach(() => setScopeProbe(probe))
  afterEach(() => setScopeProbe(null))

  test('violations stay `!honest` only, and the contradiction has its own list', () => {
    registerModule({
      id: 'contradicts',
      title: 'Contradicts',
      scope: { kind: 'independent', reads: ['scopedA'] },
    })
    registerModule({
      id: 'overclaims',
      title: 'Overclaims',
      scope: { accepts: 'any', reads: ['noPath'] },
    })

    expect(useScopeCapabilityViolations().value.map((row) => row.moduleId)).toEqual(['overclaims'])
    expect(useScopeKindContradictions().value.map((row) => row.moduleId)).toEqual(['contradicts'])
  })
})

/**
 * The arity axis: what the module REGISTERED, narrowed by what its reads can
 * carry. The claim's source is the module's own `provides` array and nothing
 * else — see the last describe for why that matters.
 */
describe('arity is derived from what a module registered', () => {
  const card = (
    subjects: CapabilityDecl['subjects'],
    extra: Partial<CapabilityDecl> = {},
  ): CapabilityDecl => ({
    id: 'card',
    title: 'Card',
    slot: STAGE_CARD_CAPABILITY_SLOT,
    subjects,
    ...extra,
  })

  describe('with no stage card, the declared `accepts` is the claim', () => {
    test('any and one-tiled stand as declared; absent ⇒ exactly-one', () => {
      expect(deriveScopeArity({ accepts: 'any' }, undefined)).toBe('any')
      expect(deriveScopeArity({ accepts: 'one-tiled' }, undefined)).toBe('one-tiled')
      expect(deriveScopeArity({ accepts: 'exactly-one' }, undefined)).toBe('exactly-one')
      expect(deriveScopeArity(undefined, undefined)).toBe('exactly-one')
    })

    test('and it reaches the resolved capability', () => {
      expect(resolveScopeDecl({ accepts: 'any', reads: ['scopedA'] }, probe, at()).arity).toBe(
        'any',
      )
      expect(
        resolveScopeDecl({ accepts: 'one-tiled', reads: ['scopedA'] }, probe, at()).arity,
      ).toBe('one-tiled')
      expect(resolveScopeDecl(undefined, probe, at()).arity).toBe('exactly-one')
    })

    test('still a claim: the probe narrows a declared `any` the same way', () => {
      const resolved = resolveScopeDecl({ accepts: 'any', reads: ['noPath'] }, probe, at())
      expect(resolved.claimed).toBe('any')
      expect(resolved.arity).toBe('exactly-one')
      expect(resolved.honest).toBe(false)
    })
  })

  describe('a stage card is the real source, keyed on slot AND subject', () => {
    test('a scopeItem card is one instance per item — one-tiled', () => {
      expect(deriveScopeArity(undefined, [card(['scopeItem'])])).toBe('one-tiled')
    })

    test('a scope card is one instance handed the whole scope — any', () => {
      expect(deriveScopeArity(undefined, [card(['scope'])])).toBe('any')
    })

    test('the same subjects in the panel slot derive nothing — the slot is half the key', () => {
      const panelCards: CapabilityDecl[] = [
        { id: 'a', title: 'A', subjects: ['scopeItem'] },
        { id: 'b', title: 'B', slot: 'panel', subjects: ['scope'] },
      ]
      expect(deriveScopeArity(undefined, panelCards)).toBe('exactly-one')
      expect(deriveScopeArity({ accepts: 'any' }, panelCards)).toBe('any')
    })

    test('a card is a claim even with no renderer — `component` is optional', () => {
      const claimOnly: CapabilityDecl = card(['scope'])
      expect(claimOnly.component).toBeUndefined()
      expect(deriveScopeArity(undefined, [claimOnly])).toBe('any')
    })
  })

  describe('`accepts` never widens a registration', () => {
    test('accepts: exactly-one over a scopeItem card resolves to exactly-one', () => {
      expect(deriveScopeArity({ accepts: 'exactly-one' }, [card(['scopeItem'])])).toBe(
        'exactly-one',
      )
    })

    test('accepts: any over a scopeItem card stays at what was registered', () => {
      expect(deriveScopeArity({ accepts: 'any' }, [card(['scopeItem'])])).toBe('one-tiled')
    })
  })

  describe('the probe narrows whatever was claimed', () => {
    test('a blocking read forces permitted, and therefore arity, to exactly-one', () => {
      const resolved = resolveScopeDecl({ reads: ['scopedA', 'noPath'] }, probe, {
        ...at(),
        provides: [card(['scope'])],
      })
      expect(resolved.claimed).toBe('any')
      expect(resolved.permitted).toBe('exactly-one')
      expect(resolved.arity).toBe('exactly-one')
    })

    test('with nothing blocking, permitted is any and the claim stands', () => {
      const resolved = resolveScopeDecl({ reads: ['scopedA'] }, probe, {
        ...at(),
        provides: [card(['scopeItem'])],
      })
      expect(resolved.permitted).toBe('any')
      expect(resolved.arity).toBe('one-tiled')
    })
  })

  describe('a stage card shapes only the views it names', () => {
    const scoped = [card(['scope'], { views: ['m:lint'] })]

    const arityAt = (subFunctionId?: string) =>
      resolveScopeDecl(undefined, probe, { ...at('m', subFunctionId), provides: scoped }).arity

    test('the named sub-function gets the claim', () => {
      expect(arityAt('lint')).toBe('any')
    })

    test('and its siblings do not', () => {
      expect(arityAt('media')).toBe('exactly-one')
      expect(arityAt()).toBe('exactly-one')
    })
  })

  describe('a bare `{ reads }` declaration is a declaration', () => {
    test('`{ reads }` alone typechecks and resolves', () => {
      // The shape the host's stats experience writes. It compiles here, which
      // is the assertion; the resolution below is the corroboration.
      const readsOnly: ScopeDecl = { reads: ['scopedA'] }
      const resolved = resolveScopeDecl(readsOnly, probe, at())
      expect(resolved.claimed).toBe('exactly-one')
      expect(resolved.arity).toBe('exactly-one')
    })
  })

  describe('the claim cannot be widened from outside the manifest', () => {
    test('an imperative stage-card registration leaves the module at exactly-one', () => {
      registerModule({ id: 'outside', title: 'Outside' })
      // The route the host's shell binding takes for `shell.info`: an
      // app-level registration, from outside every module's package. It lands
      // in `allCapabilities()`, and must NOT reach the derivation.
      registerCapability(
        {
          id: 'intruder',
          title: 'Intruder',
          slot: STAGE_CARD_CAPABILITY_SLOT,
          subjects: ['scopeItem'],
        },
        'shell',
      )
      // It really is in force — otherwise this would prove nothing but that the
      // registration failed.
      expect(allCapabilities().map((entry) => entry.id)).toContain('intruder')
      expect(resolveScopeCapability(findModule('outside')).arity).toBe('exactly-one')
    })
  })
})
