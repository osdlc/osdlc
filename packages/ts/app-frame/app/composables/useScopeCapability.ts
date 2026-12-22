/**
 * Scope capability — the honesty constraint, built as a check rather than a tag.
 *
 * # Why this is not a boolean on a manifest
 *
 * Measured across the fleet, the constraint is the DEFAULT case, not the
 * exception: most of the host's transport methods take no scope key. They
 * are single-item *by signature* and cannot fan out until someone widens them
 * (see
 * .
 *
 * A hand-maintained tag over a surface that large drifts toward claiming more
 * than the code can do: a tag saying `union` over commands that cannot take a
 * scope makes the UI lie, because the shell then shows one item's data under a
 * banner that says N.
 *
 * So the declaration here is a CLAIM, and this module is the thing that checks
 * it:
 *
 *   claimed (what the module registered)  ×  permitted (what its reads can do)
 *                                         →  arity
 *
 * with one asymmetric rule: **reality narrows a claim; a claim never widens
 * reality.** A module claiming `any` whose reads cannot carry a scope resolves
 * to `exactly-one` and is reported as a violation. A module claiming
 * `exactly-one` stays there no matter what its reads could have done — under-
 * claiming is a choice a module is allowed to make.
 *
 * `claimed` is DERIVED rather than tagged: `deriveScopeArity` reads the stage
 * cards in the module's own `provides` (see {@link ScopeArity}), falling back
 * to the declared `accepts` for a module that registers none.
 *
 * # The one axis that stays hand-declared
 *
 * Arity answers "how much of the scope can this surface take?". It cannot
 * answer the question before it — "is the scope a dimension here at all?" —
 * and no probe can: a host-process registry and a genuinely scope-shaped read
 * both reach the host through commands that take no scope key. So {@link
 * ScopeKind} is declared, absence means `scoped`, and a module that declares
 * nothing resolves to `kind: 'scoped'` with `arity: 'exactly-one'`.
 *
 * `kind` carries exactly one checkable rule, and it is one-directional:
 * `independent` together with a non-empty `reads` is a contradiction, listed
 * in `contradictions`. It is not a demotion — reality narrows an ARITY claim,
 * and has no opinion about whether a surface is on the axis — so it leaves
 * `honest` alone and is reported through its own accessor.
 *
 * # Where "derived" comes from
 *
 * The frame cannot know. It has no transport, no backend and no domain, and it
 * must not learn one. So the host installs a **probe**: given a read id, can
 * that read carry a scope? The probe is tri-state on purpose —
 *
 *   `true`      the read takes a scope key; a fan-out is possible
 *   `false`     it demonstrably cannot; any multi-item claim over it is false
 *   `undefined` the probe cannot tell
 *
 * — because "I don't know" and "no" are different, and collapsing them either
 * hides real violations or invents fake ones. An undecidable read leaves the
 * capability `unverified`: the claim stands, and the shell can list it as
 * something nobody has proved.
 *
 * the host's probe is derived from the generated transport's own signatures
 * (`a-host-contracts-package`), so it tracks the backend rather
 * than a human's memory of it.
 *
 * # What this module does NOT do
 *
 * It does not discover which reads a surface issues. That link — sub-function →
 * read ids — is declared by the module and checked against the probe; it is not
 * traced out of the code. The declaration is therefore the remaining
 * hand-maintained edge, and a much more local one than a bare `union` tag: a
 * wrong read id fails the probe loudly instead of passing quietly.
 */
import { computed, reactive, type ComputedRef } from 'vue'
// Runtime, and it closes no cycle: nothing under `useCapabilities`'s import
// tree reaches back here. The derivation lives on this side rather than in
// `useContributions.ts`, whose type-only-by-design comment guards the edge the
// other way.
import {
  capabilityMatchesView,
  STAGE_CARD_CAPABILITY_SLOT,
  type CapabilityDecl,
} from './useCapabilities'
import {
  moduleSubFunctions,
  narrowerArity,
  useContributions,
  type ModuleManifest,
  type ScopeArity,
  type ScopeDecl,
  type ScopeKind,
  type SubFunctionDecl,
} from './useContributions'
import type { ScopeItem } from './useScopeSelection'
import { useActiveSubFunction } from './useSubFunction'

/**
 * Can this read carry a scope? `undefined` means the probe cannot tell — see
 * the module docs on why that is a third answer and not a `false`.
 *
 * @experimental
 */
export type ScopeProbe = (readId: string) => boolean | undefined

// SPA-only singleton, matching every other registry in the frame. Reactive so
// installing a probe after boot re-resolves every capability already rendered.
const probeState = reactive<{ probe: ScopeProbe | null }>({ probe: null })

/**
 * Install (or clear, with `null`) the host's scope probe.
 *
 * Absence is meaningful and safe: with no probe, nothing is derived, every
 * capability reports `verified: false`, and the claimed arity stands. A host
 * that never installs one gets exactly the hand-maintained-tag behaviour — and
 * `useScopeCapabilityAudit()` will say so.
 *
 * @experimental
 */
export function setScopeProbe(probe: ScopeProbe | null): void {
  probeState.probe = probe
}

/**
 * The probe's verdict on one read id.
 *
 * @experimental
 */
export interface ScopeReadVerdict {
  readId: string
  /** `true` capable · `false` incapable · `undefined` undecidable. */
  capable: boolean | undefined
}

/**
 * The resolved truth about one module (or one of its sub-functions).
 *
 * @experimental
 */
export interface ScopeCapability {
  moduleId: string
  /** Present when the capability was resolved for a specific sub-function. */
  subFunctionId?: string
  /**
   * Whether the scope is a dimension here at all — see {@link ScopeKind}.
   * Always resolved (`scoped` when the manifest says nothing), so the UI never
   * has to default it.
   */
  kind: ScopeKind
  /**
   * The reads an `independent` surface declared anyway — the one rule on the
   * {@link kind} axis, and empty for every other combination. The ids alone:
   * there is one rule, so a reporter composes its own wording from them.
   */
  contradictions: readonly string[]
  /**
   * How much of the scope this module's own registrations claim it accepts —
   * see {@link deriveScopeArity}. A claim, not a fact.
   */
  claimed: ScopeArity
  /**
   * How much of the scope its reads can actually carry: `exactly-one` once any
   * declared read is blocking, `any` otherwise.
   */
  permitted: ScopeArity
  /**
   * What the shell must act on — `narrowerArity(claimed, permitted)`. Reality
   * narrows a claim; a claim never widens reality.
   */
  arity: ScopeArity
  /** Every declared read with the probe's verdict. */
  reads: ScopeReadVerdict[]
  /** Reads the probe said cannot carry a scope. Non-empty ⇒ demotion. */
  blocking: string[]
  /** Reads the probe could not rule on (or, with no reads, the whole claim). */
  unverified: string[]
  /** A probe ruled on at least one read and none were undecidable. */
  verified: boolean
  /** The claim survived the check. */
  honest: boolean
  /** Host-authored explanation, carried through for the UI. */
  note?: string
}

/**
 * What a module's OWN registrations claim about how much scope it accepts.
 *
 * Keyed on slot AND subject, never subject alone: an entry in
 * {@link STAGE_CARD_CAPABILITY_SLOT} whose subjects include `scopeItem` is one
 * card per item, so the frame can tile it — `one-tiled`; one whose subjects
 * include `scope` is a single card handed the whole scope — `any`. A module
 * registering both gets `any`: it shipped a renderer for the whole scope, and
 * that is what the registration says. Narrowing is a rule about a claim versus
 * reality, not about two of a module's own claims — `accepts` is how it asks
 * for less, applied through `narrowerArity` so it can only under-claim. With
 * nothing in that slot there is nothing to read off, and the declared
 * `accepts` IS the claim (`exactly-one` when it says nothing) — still narrowed
 * by the probe like any other claim.
 *
 * `provides` is the module's own array, and it must stay that way. It must
 * NEVER be `resolveCapabilities()` or `allCapabilities()`: those fold the
 * imperatively-registered store in beside manifest `provides`, and a host's
 * app-level binding already registers into it from outside every module's
 * package (the host's `shell.info`, `subjects: ['file','scopeItem']`).
 * Deriving through them would let a runtime `registerCapability` widen a
 * module's declared reach from outside the manifest that made it.
 * `resolveCapabilities` renders; `provides` declares.
 *
 * @experimental
 */
export function deriveScopeArity(
  decl: ScopeDecl | undefined,
  provides: readonly CapabilityDecl[] | undefined,
): ScopeArity {
  // An absent `slot` defaults to `panel`, so a plain equality is the whole test.
  const cards = (provides ?? []).filter((entry) => entry.slot === STAGE_CARD_CAPABILITY_SLOT)
  let registered: ScopeArity | undefined
  if (cards.some((entry) => entry.subjects.includes('scope'))) registered = 'any'
  else if (cards.some((entry) => entry.subjects.includes('scopeItem'))) registered = 'one-tiled'
  if (registered === undefined) return decl?.accepts ?? 'exactly-one'
  return decl?.accepts ? narrowerArity(registered, decl.accepts) : registered
}

/**
 * Resolve one declaration against the probe. Pure — exported so the rule can
 * be tested without a module registry, and reused by a host's own tooling.
 *
 * @experimental
 */
export function resolveScopeDecl(
  decl: ScopeDecl | undefined,
  probe: ScopeProbe | null,
  identity: {
    moduleId: string
    subFunctionId?: string
    /** The module's OWN `provides` — see {@link deriveScopeArity}. */
    provides?: readonly CapabilityDecl[]
  },
): ScopeCapability {
  const kind = decl?.kind ?? 'scoped'
  const readIds = decl?.reads ?? []

  const reads: ScopeReadVerdict[] = readIds.map((readId) => ({
    readId,
    capable: probe ? probe(readId) : undefined,
  }))

  const blocking = reads.filter((r) => r.capable === false).map((r) => r.readId)
  const unverified = reads.filter((r) => r.capable === undefined).map((r) => r.readId)

  // The claim is per ENTRY, so a stage card registered for
  // `views: ['checks:lint']` shapes only that sub-function's arity — passing
  // `decl` here would typecheck (`ScopeDecl` structurally satisfies the
  // all-optional `Pick<CapabilityDecl, 'views'>`) and make the filter
  // silently unconditional.
  const claimed = deriveScopeArity(
    decl,
    identity.provides?.filter((entry) =>
      capabilityMatchesView(entry, {
        moduleId: identity.moduleId,
        ...(identity.subFunctionId ? { subFunctionId: identity.subFunctionId } : {}),
      }),
    ),
  )
  const permitted: ScopeArity = blocking.length > 0 ? 'exactly-one' : 'any'
  // The asymmetry, in one line: reality demotes, a claim never promotes.
  const arity = narrowerArity(claimed, permitted)

  // A multi-item claim with no reads at all is the unverifiable case the module
  // docs call out: nothing to probe, so nothing is proved. `exactly-one` needs
  // no proof — it claims nothing a read could contradict.
  const nothingToCheck = reads.length === 0
  const verified =
    claimed === 'exactly-one' || (!nothingToCheck && unverified.length === 0 && Boolean(probe))

  // The `kind` rule, and the whole of it: a surface off the scope axis has no
  // business naming scope reads. Deliberately "declared reads at all" rather
  // than "reads the probe graded capable" — the probe's verdict is beside the
  // point when the claim is that the axis does not apply. One-directional:
  // `manages` reads the roster from somewhere, so its reads are expected.
  const contradictions = kind === 'independent' ? [...readIds] : []

  return {
    moduleId: identity.moduleId,
    ...(identity.subFunctionId ? { subFunctionId: identity.subFunctionId } : {}),
    kind,
    contradictions,
    claimed,
    permitted,
    arity,
    reads,
    blocking,
    unverified: nothingToCheck && claimed !== 'exactly-one' ? ['<no reads declared>'] : unverified,
    verified,
    honest: arity === claimed,
    ...(decl?.note ? { note: decl.note } : {}),
  }
}

/**
 * The declaration in force for a module, or for one of its sub-functions.
 * A sub-function's own `scope` wins; absent, it inherits the module's.
 *
 * `kind` is the one field that does not follow that rule: whether the scope is
 * a dimension at all is a fact about the EXPERIENCE, not about one of its
 * tabs, so the module's word wins when it speaks and a tab declaring its own
 * arity cannot silently drop it.
 *
 * @experimental
 */
export function effectiveScopeDecl(
  module: ModuleManifest | undefined,
  subFunctionId?: string,
): ScopeDecl | undefined {
  if (!module) return undefined
  const own = subFunctionId
    ? module.subFunctions?.find((f: SubFunctionDecl) => f.id === subFunctionId)?.scope
    : undefined
  if (!own) return module.scope
  return module.scope?.kind ? { ...own, kind: module.scope.kind } : own
}

/**
 * Resolve a module's (or sub-function's) capability against the live probe.
 *
 * @experimental
 */
export function resolveScopeCapability(
  module: ModuleManifest | undefined,
  subFunctionId?: string,
): ScopeCapability {
  return resolveScopeDecl(effectiveScopeDecl(module, subFunctionId), probeState.probe, {
    moduleId: module?.id ?? '',
    ...(subFunctionId ? { subFunctionId } : {}),
    ...(module?.provides ? { provides: module.provides } : {}),
  })
}

/**
 * The capability for the view the route is ON — the ONE per-view resolution,
 * so two pieces of chrome over one view cannot resolve different answers for
 * it. Experiences read the same resolution projected through `useViewScope`.
 *
 * Off an experience route there is no module, and the capability resolves with
 * an empty `moduleId`. Chrome that must not render there tests exactly that.
 *
 * @experimental
 */
export function useStageScopeCapability(): ComputedRef<ScopeCapability> {
  const state = useActiveSubFunction()
  return computed(() => resolveScopeCapability(state.value.module, state.value.active?.id))
}

/**
 * Every capability in the registry — module level plus one row per declared
 * sub-function.
 *
 * @experimental
 */
export function useScopeCapabilityAudit(): ComputedRef<ScopeCapability[]> {
  const contributions = useContributions()
  return computed(() => {
    const rows: ScopeCapability[] = []
    for (const module of contributions.experiences) {
      rows.push(resolveScopeCapability(module))
      for (const fn of moduleSubFunctions(module)) {
        // TODO: A sub-function with no own `scope` is skipped, even when a view-scoped stage card in
        // `provides` gives it its own arity claim. Also audit sub-functions that a stage card names.
        if (fn.scope) rows.push(resolveScopeCapability(module, fn.id))
      }
    }
    return rows
  })
}

/**
 * The audit rows where a claim did not survive the check.
 *
 * An experience that claims `any` over reads that cannot take a scope is a BUG
 * the system can point at, not a lie the UI has to repeat. A host wires this to whatever it uses to notice bugs —
 * a failing test, a dev-mode console warning, a row on a diagnostics page.
 *
 * @experimental
 */
export function useScopeCapabilityViolations(): ComputedRef<ScopeCapability[]> {
  const audit = useScopeCapabilityAudit()
  return computed(() => audit.value.filter((row) => !row.honest))
}

/**
 * The audit rows that declared themselves off the scope axis and then named
 * scope reads.
 *
 * Its own accessor rather than a widening of
 * {@link useScopeCapabilityViolations}: an over-claim and a contradiction are
 * different defects with different fixes, and a host reporting them has
 * different things to say about each.
 *
 * @experimental
 */
export function useScopeKindContradictions(): ComputedRef<ScopeCapability[]> {
  const audit = useScopeCapabilityAudit()
  return computed(() => audit.value.filter((row) => row.contradictions.length > 0))
}

/**
 * Does a scope of `size` get honoured under this capability?
 *
 * `one-tiled` and `exactly-one` differ in kind, not in honesty: a tiled surface
 * shows every item, it just refuses to combine them. Only `exactly-one` drops
 * items on the floor, which is the one case the UI must confess to.
 *
 * Judged on `arity`, the narrower of what was claimed and what the reads
 * permit.
 *
 * @experimental
 */
export function scopeIsHonoured(capability: ScopeCapability, size: number): boolean {
  return size <= 1 || capability.arity !== 'exactly-one'
}

/**
 * Which statement a scope notice can honestly make — see {@link scopeNoticeSource}.
 *
 * @experimental
 */
export type ScopeNoticeSource = 'narrowed' | 'host' | 'unknown'

/**
 * Which item a one-item view is really showing, as a shape rather than a
 * declaration.
 *
 * The obvious reading — "it must be showing the first item in scope" — is right
 * for a view that keys its reads on a scope item and wrong for one that does
 * not. A read taking NO item handle reads whatever the host is implicitly
 * pointed at, which may not be in the scope at all; naming the scope's first
 * item there would be the same class of lie the notice exists to prevent.
 * Nothing has to declare which case it is, because the probe already
 * knows: `blocking` is the ids of reads it graded incapable, and non-empty is
 * exactly "at least one declared read cannot honour a named item".
 *
 * Deliberately `blocking.length` and NOT "every read is incapable". The two
 * disagree wherever a view mixes an incapable read with an ungraded one, and
 * there the second form would have the notice name the first item in scope for
 * a view whose reads take no handle at all.
 *
 *   - `narrowed` — nothing blocks, so the view really did key on one item and
 *     the notice names the one the URL resolved to.
 *   - `host` — something blocks and the host named the item its pointer holds.
 *   - `unknown` — something blocks and no host registered a fallback item, so
 *     the notice names none. Absence is safe: this is the statement a host that
 *     adopts nothing keeps getting.
 *
 * @experimental
 */
export function scopeNoticeSource(
  capability: ScopeCapability,
  fallbackItem: ScopeItem | null,
): ScopeNoticeSource {
  if (capability.blocking.length === 0) return 'narrowed'
  return fallbackItem ? 'host' : 'unknown'
}
