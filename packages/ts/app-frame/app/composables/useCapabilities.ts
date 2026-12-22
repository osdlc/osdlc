/* oxlint-disable no-console -- the frame reports host contract violations on the console */
/**
 * The capability registry — `resolve(subject, slot)`, and the whole of the
 * context panel's logic.
 *
 * `k-capability-system.html` is the specification: there is always a subject —
 * one file, one vault, several vaults, or a set of search results — and modules
 * declare which subject shapes they can serve. This is that, with three
 * differences:
 *
 * 1. **It is a registry, not a table** (extension contract §2b.1 in
 *    `multi-vault-ux/IMPLEMENTATION.md`). Nothing is built in: every entry
 *    arrives through {@link registerCapability} or through a module manifest's
 *    `provides`, and the frame ships ZERO seeds, so the public API is the only
 *    way in.
 * 2. **The view is a second axis.** The panel resolves from
 *    `(selection × view)`, because an entry like `checks:lint → Rules/Scans`
 *    names a *place in the app* rather than a subject shape. So a declaration
 *    may also name views (`'checks'`, or `'checks:lint'`), and absence means
 *    every view, the same defaults-by-absence rule the rest of the frame uses.
 * 3. **A tab can carry a live number.** `badge` is a function the frame calls
 *    INSIDE a computed, so a provider returns it from its own reactive state and
 *    the tab tracks it — no data, no fetching and no domain type ever reaches
 *    this file.
 *
 * # Slots
 *
 * `slot` is the second axis: the same provider can offer a `lens` (a
 * centre-stage view) and a `panel` (a dock tab) for different subject shapes, so
 * the dock, the top tabs and the palette are three renderings of one registry
 * query. The frame names three slots:
 *
 *   {@link DEFAULT_CAPABILITY_SLOT}    `<ShellContextDock>`, in the layout's
 *                                      `aux` rail — one tab per capability
 *   {@link STAGE_CARD_CAPABILITY_SLOT} `<ShellStageCards>`, on the centre
 *                                      stage — one tile per item in scope
 *   {@link LENS_CAPABILITY_SLOT}       what a HOST's stage mounts for the
 *                                      document it is showing — resolved by
 *                                      {@link resolveLens}, painted by the host
 *
 * The type stays an open string so a host can define and query its own, and a
 * registration naming one of THOSE is inert rather than wrong: nothing in the
 * frame paints it.
 *
 * This file does not rank or cap. `order` is the whole of the ordering story;
 * per-user pinning belongs with the Settings surface, not here. The spec names
 * that as where this breaks: resolution unranked, every subject drowns in tabs.
 */
import { computed, reactive, type ComputedRef } from 'vue'
import { useActiveScope } from './useActiveScope'
import { useContributions } from './useContributions'
import type { ScopeItem } from './useScopeSelection'
import { useActiveSubFunction } from './useSubFunction'
import {
  isQuerySelection,
  isScopeItemSelection,
  subjectOf,
  useShellSelection,
  type ShellSelection,
  type Subject,
} from './useShellSelection'

/**
 * Where a capability renders. The frame names three — see
 * {@link DEFAULT_CAPABILITY_SLOT}, {@link STAGE_CARD_CAPABILITY_SLOT} and
 * {@link LENS_CAPABILITY_SLOT} — and the type stays open so a host can define
 * and query its own (`action`). Name a slot through its constant, never a
 * re-spelt literal.
 *
 * @experimental
 */
export type CapabilitySlot = 'panel' | (string & {})

/**
 * The frame's default slot — the dock.
 *
 * @experimental
 */
export const DEFAULT_CAPABILITY_SLOT: CapabilitySlot = 'panel'

/**
 * The centre stage. The SUBJECT of an entry registered here is what carries a
 * module's arity: a `scopeItem` card is one instance per item, which
 * `<ShellStageCards>` tiles; a `scope` card claims the whole scope, which no
 * frame renderer paints — an `any` view combines the scope on its own routed
 * page, so that entry is read as a claim and nothing else. `deriveScopeArity`
 * (`useScopeCapability.ts`) keys on this constant AND that subject, which is
 * why the slot name is a constant rather than a literal at each site.
 *
 * Frame-side renderers import it from here. A host manifest imports the
 * mirror of it from `a-host-transport-package`, because an experience package
 * depends on that and deliberately not on `@osdlc/app-frame`. Neither side
 * re-spells the string.
 *
 * @experimental
 */
export const STAGE_CARD_CAPABILITY_SLOT: CapabilitySlot = 'stage-card'

/**
 * A document's own renderer — what a host's stage mounts for the thing it is
 * showing, in place of whatever it would print otherwise.
 *
 * The frame paints nothing here. It stores the registration and answers
 * {@link resolveLens}; a host asks that question of the document it holds
 * (`DocumentTab.view`) and mounts the answer. That split is what lets an
 * experience own what its own documents look like on a stage the experience
 * does not own — without the frame learning a single word of what is inside
 * one.
 *
 * @experimental
 */
export const LENS_CAPABILITY_SLOT: CapabilitySlot = 'lens'

/**
 * Which view the shell is in: the active module, and its active sub-function.
 *
 * @experimental
 */
export interface ViewRef {
  moduleId?: string
  subFunctionId?: string
}

/**
 * Everything a capability is told about what it is being asked to describe.
 *
 * @experimental
 */
export interface CapabilityContext {
  /** The subject shape resolution ran against. */
  subject: Subject
  /** The effective selection — `null` when the subject is the whole scope. */
  selection: ShellSelection
  /** The items currently in scope, in the host's own order. */
  scope: readonly ScopeItem[]
  /** Where in the app this is being asked. */
  view: ViewRef
}

/**
 * What a tab may carry beside its title. `null`/`undefined` renders nothing.
 *
 * @experimental
 */
export type CapabilityBadge = string | number | null | undefined

/**
 * A capability a module offers: "I can serve these subject shapes, here".
 *
 * @experimental
 */
export interface CapabilityDecl {
  /** Unique within the slot. Conventionally `<module>.<name>`. */
  id: string
  title: string
  /** Lucide icon name (`i-lucide-*`). */
  icon?: string
  /**
   * Absent = `panel`. See {@link STAGE_CARD_CAPABILITY_SLOT} and
   * {@link LENS_CAPABILITY_SLOT} for the other two the frame names.
   */
  slot?: CapabilitySlot
  /** The subject shapes this capability can serve. Empty = it never resolves. */
  subjects: readonly Subject[]
  /**
   * Views this is offered in: `'<moduleId>'` for a whole module, or
   * `'<moduleId>:<subFunctionId>'` for one of its functions. Absent = every
   * view, which is what a subject-only capability (the mock's whole table)
   * wants.
   */
  views?: readonly string[]
  order?: number
  /**
   * The renderer, opaque to the frame (in practice a Vue component, usually
   * `defineAsyncComponent(() => import('./Panel.vue'))` so it stays lazy). It
   * is handed one prop: `context`, a {@link CapabilityContext}.
   */
  component?: unknown
  /**
   * A live count for the tab. Called inside a computed, so reading the
   * provider's own reactive state here is what makes the number track. Keep it
   * cheap — it runs on every resolution, not on every render of the panel.
   *
   * A DOCK affordance, and only that: a tab has a strip of chrome to carry a
   * number, a stage card has none, so `<ShellStageCards>` never calls this.
   */
  badge?: (context: CapabilityContext) => CapabilityBadge
}

/**
 * A registered capability, with its slot resolved and its owner stamped.
 *
 * @experimental
 */
export interface RegisteredCapability extends CapabilityDecl {
  slot: CapabilitySlot
  /**
   * The owner's id: the declaring module for a manifest entry, or the `from`
   * passed to {@link registerCapability}.
   */
  from?: string
}

// SPA-only singleton, matching every other registry in the frame.
const state = reactive<{ capabilities: RegisteredCapability[] }>({ capabilities: [] })

/**
 * Register one capability imperatively. Returns its unregister function,
 * matching `registerActiveScope` / `registerPathSegments`.
 *
 * This is the surface an APP-level registration uses — code outside any
 * experience's package, e.g. the host's shell binding contributing an Info
 * panel over its own vault registry. A module manifest's `provides` does NOT
 * go through this function — {@link allCapabilities} reads `provides` directly
 * off the manifest instead — but the two sources land in the same resolution.
 *
 * @experimental
 */
export function registerCapability(decl: CapabilityDecl, from?: string): () => void {
  const slot = decl.slot ?? DEFAULT_CAPABILITY_SLOT
  if (state.capabilities.some((entry) => entry.id === decl.id && entry.slot === slot)) {
    console.warn(`[frame] duplicate capability ignored: ${slot}/${decl.id}`)
    return () => {}
  }
  const entry: RegisteredCapability = { ...decl, slot, ...(from ? { from } : {}) }
  state.capabilities.push(entry)
  return () => {
    const index = state.capabilities.indexOf(entry)
    if (index !== -1) state.capabilities.splice(index, 1)
  }
}

/**
 * Drop every imperatively-registered capability. Test-only.
 *
 * @experimental
 */
export function resetCapabilities(): void {
  state.capabilities.splice(0, state.capabilities.length)
}

/**
 * Does this declaration apply in this view? Absent `views` = everywhere;
 * `'checks'` = any of checks's functions; `'checks:lint'` = that one function.
 *
 * @experimental
 */
export function capabilityMatchesView(decl: Pick<CapabilityDecl, 'views'>, view: ViewRef): boolean {
  if (!decl.views || decl.views.length === 0) return true
  return decl.views.some((ref) => {
    const separator = ref.indexOf(':')
    const moduleId = separator === -1 ? ref : ref.slice(0, separator)
    if (moduleId !== view.moduleId) return false
    if (separator === -1) return true
    return ref.slice(separator + 1) === view.subFunctionId
  })
}

/**
 * Every capability in force: the imperatively-registered ones plus the ones
 * declared in module manifests.
 *
 * Manifest capabilities are DERIVED rather than copied into this store on
 * registration — a module's `provides` is already reactive data the frame owns,
 * and reading it here means unregistering a module (or resetting the module
 * registry in a test) takes its capabilities with it, with no second store to
 * keep in step.
 *
 * @experimental
 */
export function allCapabilities(): RegisteredCapability[] {
  const contributions = useContributions()
  const declared: RegisteredCapability[] = []
  for (const module of contributions.experiences) {
    // TODO: `provides` resolves for modules the viewer lacks permission for. Skip a module when
    // `modulePermitted(module)` is false, as `contributorPermitted` does for panels.
    for (const decl of module.provides ?? []) {
      declared.push({ ...decl, slot: decl.slot ?? DEFAULT_CAPABILITY_SLOT, from: module.id })
    }
  }
  return [...declared, ...state.capabilities]
}

/**
 * THE query. The mock's `resolve(slot)` with the subject passed in rather than
 * read off a global, plus the view axis.
 *
 * Pure with respect to Vue: it reads two reactive registries, so calling it
 * inside a computed tracks them, and calling it outside one is a plain
 * snapshot — which is what makes it testable without a component instance.
 *
 * @experimental
 */
export function resolveCapabilities(
  subject: Subject,
  slot: CapabilitySlot = DEFAULT_CAPABILITY_SLOT,
  view: ViewRef = {},
): RegisteredCapability[] {
  return allCapabilities()
    .filter(
      (entry) =>
        entry.slot === slot &&
        entry.subjects.includes(subject) &&
        capabilityMatchesView(entry, view),
    )
    .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
}

/**
 * THE stage-card query: {@link resolveCapabilities} with the subject pinned to
 * `scopeItem`, which is what makes a card one instance PER item in scope.
 *
 * Pinned, not read off the live selection.
 * `useCapabilityResolution(STAGE_CARD_CAPABILITY_SLOT)` looks like the right
 * call and is the wrong one: it binds the subject to the shell selection, which
 * is `'scope'` whenever nothing is drilled into, so the tiles would vanish the
 * moment a user cleared a selection.
 *
 * This is a RENDER query, not the arity derivation — that is `deriveScopeArity`
 * in `useScopeCapability.ts`, over a module's own `provides`. So this may
 * legitimately return an imperatively-registered card.
 *
 * @experimental
 */
export function resolveStageCards(view: ViewRef = {}): RegisteredCapability[] {
  return resolveCapabilities('scopeItem', STAGE_CARD_CAPABILITY_SLOT, view)
}

/**
 * THE lens query: the capability registered in {@link LENS_CAPABILITY_SLOT}
 * whose `id` is `view`, or `undefined` when nobody claimed that key.
 *
 * Matched on `id` ALONE — not on subject, and not on the view axis.
 *
 * - Not on subject, because a lens is asked for by a document that already
 *   names itself. The subject axis exists so the dock can offer panels for
 *   whatever happens to be selected; here the caller has one thing in hand and
 *   is asking what draws it. Re-deriving the subject to filter an answer the
 *   caller already addressed by name would only add a way to get nothing back.
 * - Not on the view axis, for a sharper reason: the whole point is that a
 *   host's stage can render another experience's document. Filtering by the
 *   route's module would make the lens resolve only where its owner is already
 *   on screen, which is the one place it is not needed.
 *
 * `subjects` is still declared (the type requires it) and still true; it is
 * simply not what this query asks. A registration in this slot is a claim on a
 * NAME: {@link registerCapability} refuses a duplicate id within a slot, but
 * only for IMPERATIVE registrations — manifest-declared capabilities
 * (`provides`) bypass that check entirely (see {@link allCapabilities}), so
 * two modules naming the same lens id collide silently and the
 * earlier-registered one wins (`.find()` returns the first match). The
 * `<module>.<name>` id convention is what keeps that from happening in
 * practice, not an enforced guarantee.
 *
 * @experimental
 */
export function resolveLens(view: string | undefined): RegisteredCapability | undefined {
  if (view === undefined) return undefined
  return allCapabilities().find((entry) => entry.slot === LENS_CAPABILITY_SLOT && entry.id === view)
}

/**
 * One tile's context — the same {@link CapabilityContext} a dock panel is
 * handed, with `selection` naming this tile's own item and `scope` carrying
 * the whole set beside it.
 *
 * The subject comes from `subjectOf(selection)` rather than a re-spelt
 * `'scopeItem'`: that function exists so there is exactly one copy of the
 * selection-to-subject rule, and a tile is not the place for a second. No new
 * type either — `ScopeItemSelection` already names exactly one item.
 *
 * @experimental
 */
export function stageCardContext(
  item: ScopeItem,
  scope: readonly ScopeItem[],
  view: ViewRef,
): CapabilityContext {
  const selection: ShellSelection = { scopeItem: item.id }
  return { subject: subjectOf(selection), selection, scope, view }
}

/**
 * A string that changes whenever a capability's input does — what a
 * `ShellSlotBoundary` takes as `resetKey`, so a provider that failed for one
 * input is tried again for the next. Built from the typed fields one by one
 * rather than `JSON.stringify` of the whole context: a host value that does not
 * serialise (a Map reads as `{}`, a cycle throws) can neither hide a change nor
 * break the render that asks. Every typed field counts, scope items' labels,
 * hues and availability included; an absent optional field (`path`, `hue`, a
 * view's ids) is kept apart from an empty one.
 *
 * @experimental
 */
export function capabilityContextKey(context: CapabilityContext): string {
  const { subject, selection, scope, view } = context
  const optional = (value: unknown) => (value === undefined ? null : String(value))
  const parts: (string | null)[] = [subject]
  if (isQuerySelection(selection)) parts.push('query', String(selection.query))
  else if (isScopeItemSelection(selection)) {
    parts.push('item', String(selection.scopeItem), optional(selection.path))
  } else parts.push('none')
  parts.push(optional(view.moduleId), optional(view.subFunctionId))
  for (const item of scope) {
    parts.push(String(item.id), String(item.label), optional(item.hue), optional(item.available))
  }
  return JSON.stringify(parts)
}

/**
 * The live context: subject and selection from the shell selection contract,
 * scope from the host's provider, view from the route.
 *
 * @experimental
 */
export function useCapabilityContext(): ComputedRef<CapabilityContext> {
  const selection = useShellSelection()
  const scope = useActiveScope()
  const subFunction = useActiveSubFunction()
  return computed(() => ({
    subject: subjectOf(selection.value),
    selection: selection.value,
    scope: scope.value,
    view: {
      moduleId: subFunction.value.module?.id,
      subFunctionId: subFunction.value.active?.id,
    },
  }))
}

/**
 * The context a stage hands the LENS it mounts: the same live context, with
 * the selection pinned to the document being drawn.
 *
 * A lens is mounted for one document and reads the selection to find out which
 * (`ApNoteLens.vue`). The window's own selection is not that document once the
 * stage splits: each stage holds its own, and only one of them is what the
 * window is pointing at, so a lens reading {@link useCapabilityContext}
 * directly would describe a neighbour's document the moment another stage took
 * focus. Every stage that mounts a lens therefore passes the document it is
 * drawing, and gets a context that agrees with it.
 *
 * `scope` and `view` still come from the live context: they describe where in
 * the app this is, which is the same question for every stage.
 *
 * @experimental
 */
export function useDocumentCapabilityContext(
  document: () => { scopeItem: string; path: string } | undefined,
): ComputedRef<CapabilityContext> {
  const live = useCapabilityContext()
  return computed(() => {
    const target = document()
    if (target === undefined) return live.value
    const selection: ShellSelection = { scopeItem: target.scopeItem, path: target.path }
    return { ...live.value, subject: subjectOf(selection), selection }
  })
}

/**
 * The capabilities that resolve right now for a slot. Reactive.
 *
 * @experimental
 */
export function useCapabilityResolution(
  slot: CapabilitySlot = DEFAULT_CAPABILITY_SLOT,
): ComputedRef<RegisteredCapability[]> {
  const context = useCapabilityContext()
  return computed(() => resolveCapabilities(context.value.subject, slot, context.value.view))
}

/**
 * The stage cards that resolve right now for the view the route is on.
 * Reactive, and the view axis is the only one it reads — the subject is
 * {@link resolveStageCards}' own.
 *
 * @experimental
 */
export function useStageCards(): ComputedRef<RegisteredCapability[]> {
  const context = useCapabilityContext()
  return computed(() => resolveStageCards(context.value.view))
}
