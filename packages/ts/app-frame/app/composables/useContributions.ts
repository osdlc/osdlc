/* oxlint-disable no-console, unicorn/no-useless-spread -- the frame reports host contract violations on the console; a spread copy is a snapshot of a collection the loop changes */
import { computed, effectScope, markRaw, reactive, shallowReactive } from 'vue'
// TYPE-ONLY, and deliberately so: `useCapabilities` reads this module's
// registry to derive manifest-declared capabilities, so a runtime import back
// the other way would close a cycle. The type is erased, and the registry
// stays one-directional.
import type { CapabilityDecl } from './useCapabilities'
// TYPE-ONLY, and deliberately so: `useShellWindow` reads this module's command
// registry, so a runtime import back the other way would close a cycle. The
// type is erased, and the registry stays one-directional.
import type { ShellWindowMode } from './useShellWindow'
import { can } from './useAccess'
import type { Permission } from '../utils/access'
import type { WindowClosePolicy } from '../utils/detachedView'
import type { KeybindingMap, KeybindingSpec } from '../utils/keybinding'
// Imported explicitly, unlike the auto-imported `registerSettings`,
// `registerContextMenu` and `registerDeepLink`, so `registerModule` forwards
// docs outside a Nuxt runtime with no stubbed global. `useDocs` imports only a
// type from here, so this closes no cycle.
import { registerDoc } from './useDocs'
import { registerShortcuts } from './useShortcuts'
import { registerSettings } from './useSettings'
import { registerContextMenu } from './useContextMenu'
import { registerDeepLink } from './useDeepLinks'
import { withQuery } from '../utils/withQuery'
import { parseWhen, type ContextValue } from '../utils/when'
import { useContextKeys } from './useContextKeys'
import { followFocusKey } from './useFocusedElement'

/**
 * The contribution/module contract, owned by the frame and deliberately
 * framework-free (no host-domain imports): a module's manifest is plain
 * data the frame can render before loading any module code. Components are
 * referenced as opaque values supplied by the module's register plugin; the
 * frame treats them as render-only. A host (for example, a product app) registers its
 * own manifests through {@link registerModule}; those manifests
 * structurally satisfy {@link ModuleManifest}.
 */

/**
 * A sidebar/home navigation entry contributed by a module.
 *
 * @experimental
 */
export interface NavContribution {
  label: string
  /** Route path, e.g. `/apps/notes`. A module owns its base-route prefix. */
  to: string
  /** Lucide icon name (`i-lucide-*`), rendered via <UIcon>. */
  icon?: string
  order?: number
}

/**
 * How a command was reached: its chord, a native menu row, or a palette pick.
 *
 * @experimental
 */
export type CommandVia = 'keybinding' | 'menu' | 'palette'

/**
 * A command-palette entry. `run` is lazy — nothing loads until invoked.
 *
 * @experimental
 */
export interface CommandContribution {
  id: string
  title: string
  /** Descriptive hint text; `keybinding` is the palette affordance, not this. */
  hint?: string
  /** `via` says how the command was reached; a caller that does not say passes nothing. */
  run: (via?: CommandVia) => void | Promise<void>
  /**
   * Portable chord, e.g. `'mod+n'` (see `parseChord`/`matchChord`/`chordHint` in
   * `@osdlc/ui`'s `utils/chords.ts`),
   * or a map that varies by runtime and OS (`utils/keybinding.ts`), e.g.
   * `{ desktop: 'mod+w' }` for a chord the browser keeps for itself. A list
   * binds several chords, the primary one first: `['mod+d', 'mod+\\']`.
   * `useWindowCommands()` resolves it for this window and lays the person's own
   * shortcuts over it.
   */
  keybinding?: KeybindingSpec
  /**
   * Availability clause over the context keys (`utils/when.ts`: `&&`, `||`, `!`,
   * `==`, `!=`), e.g. `"activeModule == 'notes' && !terminalFocus"`. Omitted =
   * always available. Rejected at registration if it does not parse.
   *
   * Which command a shared chord runs, and what runs from a text control, is
   * `pickBinding` in `utils/keybindingPick.ts`.
   */
  when?: string
  /**
   * Which WINDOW MODES this command exists in. Absent = every mode, so an
   * existing registration that says nothing behaves exactly as it did.
   *
   * This is how a cross-scope verb stays out of a focused window — not by the
   * window hiding a button, but by the command never resolving there. See
   * `useShellWindow.ts`; `useWindowCommands()` is what every dispatch
   * surface reads.
   */
  windows?: readonly ShellWindowMode[]
  /**
   * Permissions the viewer must hold for this command to exist; absent = none.
   * Like `windows`, a failing command never resolves, so the palette,
   * keybindings and native menu all lose it together. The same field gates
   * settings sections and context-menu rows, and a module's
   * {@link ModuleManifest.requiresPermissions} is stamped onto those that
   * declare none, whether in its manifest or registered from its `setup`.
   */
  requires?: readonly Permission[]
}

/**
 * A command as `useWindowCommands()` hands it out: its chords resolved for this
 * runtime and OS, with the person's own over the declared ones.
 *
 * @experimental
 */
export type WindowCommand = Omit<CommandContribution, 'keybinding'> & {
  /** The primary chord, the one a hint shows. Absent when the command has none. */
  keybinding?: string
  /** Every chord, the primary one first, when there are several. Read them with `commandChords`. */
  keybindings?: readonly string[]
  /** The declared map, so the shortcuts panel can show the other runtime's chord. */
  keybindingMap?: KeybindingMap
  /** The declared chords; present only when the person changed them. */
  defaultKeybindings?: readonly string[]
}

/**
 * Does the viewer hold every permission in `requires`? Absent = yes. The one
 * rule every resolver filters through.
 *
 * @experimental
 */
export function permitted(requires: readonly Permission[] | undefined): boolean {
  return requires === undefined || requires.every(can)
}

/**
 * A context-menu row contributed against a `targetType` (e.g. `'note'`).
 * Generic over the subject type the row is shown for; defaults to
 * `unknown` since the frame stays domain-free and doesn't know any
 * module's domain types.
 *
 * @experimental
 */
export interface ContextMenuItemDecl<S = unknown> {
  id: string
  label: string | ((s: S) => string)
  intent?: 'neutral' | 'danger'
  /** The hint shown on the row; resolved like a command's. */
  keybinding?: KeybindingSpec
  /**
   * The command this row stands for. The hint is then that command's chord in
   * this window, the person's own included; `keybinding` is used while no such
   * command exists here.
   */
  command?: string
  when?: (s: S) => boolean
  order?: number
  /** Permissions the viewer must hold for the row to appear; absent = none. */
  requires?: readonly Permission[]
  run: (s: S) => void | Promise<void>
}

/**
 * One row of a {@link ContextMenuGroupDecl}, as the host resolved it.
 *
 * @experimental
 */
export interface ContextMenuRow {
  /** Unique within its group; namespaced by the group's id in the menu. */
  id: string
  label: string
  intent?: 'neutral' | 'danger'
}

/**
 * A GROUP of rows whose membership nobody can know until the menu is open:
 * the installed apps that can open THIS file, the devices that can receive
 * it, the recent targets for it. Registered per target type beside the
 * {@link ContextMenuItemDecl} rows and asked once per right-click.
 *
 * A separate declaration, not a dynamic `label` on the item decl, because
 * these are N rows that do not exist until the host has been asked.
 * The menu opens on the click with a loading row and the answer replaces it:
 * a right-click that waited on the host before drawing anything would read as
 * a menu that failed to open.
 *
 * A `list` that rejects renders as {@link ContextMenuGroupDecl.emptyLabel},
 * the same as one that answers nothing: a menu has nothing useful to say
 * about the difference.
 *
 * @experimental
 */
export interface ContextMenuGroupDecl<S = unknown> {
  /** Unique within the target type, conventionally `<module>.<name>`. */
  id: string
  /** Heading over the rows. Omit for an unlabelled group. */
  label?: string
  order?: number
  when?: (s: S) => boolean
  /** Permissions the viewer must hold for the group to appear; absent = none. */
  requires?: readonly Permission[]
  /** What the group says when it resolves to nothing. */
  emptyLabel?: string
  /** The rows this group stands for, asked once per open. */
  list: (s: S) => Promise<ContextMenuRow[]>
  /** Run the row the user picked, named by its own id. */
  run: (s: S, rowId: string) => void | Promise<void>
}

/**
 * A component contributed into a named extension point. The component is
 * opaque to the frame (in practice a Vue component, usually
 * `defineAsyncComponent(() => import('./Widget.vue'))` so it stays lazy).
 *
 * @experimental
 */
export interface ExtensionContribution {
  /** Unique within the point, conventionally `<module>.<name>`. */
  id: string
  /** The module id that contributed it (stamped by the registry). */
  from?: string
  component: unknown
  order?: number
}

/**
 * A tool panel a module contributes into one of the frame's regions: `left` or
 * `right` of the stage, or `bottom` under it, each a tabbed strip.
 *
 * `component` is opaque to the frame, as for {@link ExtensionContribution}; the
 * frame mounts it once and keeps it mounted while another tab is showing, so a
 * panel keeps its state (a terminal keeps its scrollback). The panel's root
 * carries `data-panel-id`, which is what sets the `panelFocus.<id>` context key.
 *
 * @experimental
 */
export interface PanelContribution {
  /** Unique across the frame, conventionally `<module>.<name>`. It names the `panelFocus.<id>` context key. */
  id: string
  /** The tab label. */
  title: string
  /** An icon name for the tab, drawn by the host (`i-lucide-terminal`). */
  icon?: string
  /**
   * The panel's default region: `left`, `right` (beside the stage) or `bottom`
   * (under it). The user can move a panel; the move persists apart from this
   * default (`usePanelLocations.ts`).
   */
  location: 'left' | 'right' | 'bottom'
  component: unknown
  /** The module id that contributed it (stamped by the registry). */
  from?: string
  /** Tab order, ascending. Absent = 0. */
  order?: number
  /**
   * The panel can move into its own window and back ( , `useDetachedViews.ts`).
   * Requires `serialize` and `restore`; registration throws without them.
   */
  detachable?: boolean
  /**
   * The state to carry when the panel leaves or returns, as flat strings. Runs
   * in the window that currently shows the panel: at detach (main window), and
   * at dock or window close (detached window). `instanceKey` is `main` for the
   * whole panel, or a detached sub-view's own key (a tab).
   */
  serialize?: (instanceKey: string) => Record<string, string>
  /**
   * Apply state produced by `serialize`. Runs in the window that is about to
   * show the panel: before the detached view mounts, and in the main window on
   * dock or on a window close whose policy is `dock`.
   *
   * The params are untrusted: in a browser they come straight from the
   * `view.state` URL parameter. Validate them before use.
   */
  restore?: (params: Record<string, string>, instanceKey: string) => void
  /**
   * What closing the detached window (not `view.dock`) does to the panel.
   * `dock` (the default) returns it to the region with its serialized state;
   * `close` discards the state: the panel returns to the region and renders fresh.
   */
  onWindowClose?: WindowClosePolicy | (() => WindowClosePolicy)
  /**
   * The detached window closed under the `close` policy: the main window got the
   * view's final state (`params`, as `serialize` produced it) and discarded it.
   * Runs in the main window BEFORE the panel returns to the region, so a module
   * can finish what the discarded state meant (end its sessions, reset the panel)
   * and the panel mounts into the result. It runs in the same step as the
   * `onWindowClose` read that chose `close`: a module that needs more than the
   * frame policy (the terminal's background vs kill) keeps what it decided there.
   * Not called when the policy is `dock`, and not when the main window is gone.
   */
  onWindowDiscard?: (instanceKey: string, params: Record<string, string>) => void
  /**
   * Resolves when the carried state is really on screen in the detached window
   * (the terminal's sessions attached). The window reports `detached` after it,
   * so the main window drops its copy only then. A rejection or {@link
   * DETACH_READY_TIMEOUT_MS} reports anyway: a stuck view must not hold the
   * detach back until the ack timeout rolls it back.
   */
  ready?: (instanceKey: string) => Promise<void>
}

/**
 * Declaration of an extension point a module opens to the others.
 *
 * @experimental
 */
export interface ExtensionPointDecl {
  id: string
  description?: string
}

/**
 * A settings-surface section contributed by a module (or registered
 * imperatively by the host). One of two modes, not enforced by the type
 * system:
 *
 * - **Component mode**: `component` is an opaque Vue component rendered as-is.
 * - **Declarative/zod mode**: `namespace` + `schema` describe a settings
 *   bundle persisted via the settings transport; `schema` is typed `unknown`
 *   because the frame stays framework-free (no zod import).
 *
 * @experimental
 */
export interface SettingsSectionDecl {
  id: string
  title: string
  description?: string
  order?: number
  /**
   * Icon for the Settings window's left nav row (`m7`'s `.setnav button` —
   * every row carries one). Any name the host's icon set resolves; omitted
   * rows get a neutral default rather than a gap, so this stays optional.
   */
  icon?: string
  /** Component mode: an opaque Vue component. */
  component?: unknown
  /** Declarative/zod mode: the settings-store namespace this section edits. */
  namespace?: string
  /** Declarative/zod mode: a zod object schema describing the namespace's shape. */
  schema?: unknown
  /** Permissions the viewer must hold for the section to be listed; absent = none. */
  requires?: readonly Permission[]
  /** Declarative mode: per-field `requires`, by field key. A failing field is not rendered. */
  fieldRequires?: Readonly<Record<string, readonly Permission[]>>
  /** Declarative mode: field titles by key; needed for a key that is not a plain word. */
  fieldLabels?: Readonly<Record<string, string>>
}

/**
 * One page of a module's manual, assembled into the help surface. The registry
 * that holds them lives in `useDocs.ts`.
 *
 * @experimental
 */
export interface DocPageDecl {
  /**
   * Slug, unique within the contributing module. Also the second half of the
   * page's address (`?doc=<module>/<id>`), so it is user-visible and worth
   * spelling as words: `getting-started`, not `p1`.
   */
  id: string
  /** Human title — the sidebar row and the page's heading. */
  title: string
  /** One line shown under the page's heading. */
  summary?: string
  /**
   * Sort order within the module's chapter. Lower first; pages that tie, and
   * pages that declare nothing, fall back to title order so the sidebar is
   * never arbitrary.
   */
  order?: number
  /**
   * Loads the page's markdown. A loader rather than a string so a corpus stays
   * lazy — `() => import('../docs/x.md?raw')` splits each page into its own
   * chunk, and a manual nobody opens costs nothing but its title.
   *
   * The markdown must be a body with no frontmatter. The help surface hands it
   * to the heading and block slicers as is, and they read a leading `---` as a
   * thematic break. The frontmatter splitter (`@osdlc/frontmatter-lossless`)
   * is not a dependency of this package, so the surface does not split.
   */
  source: () => string | Promise<string>
}

/**
 * A chord handled outside the keydown dispatcher (an editor keymap, a widget's
 * own keys), declared so the shortcuts panel can list it. It is not a command:
 * the palette and the dispatcher never see it. The registry is `useShortcuts.ts`.
 *
 * @experimental
 */
export interface ShortcutDecl {
  /** Unique within the contributing module. */
  id: string
  title: string
  /** Portable chord, several that do the same thing, or a runtime/OS map. */
  keybinding: KeybindingSpec
  /** Where the chord works, the panel's group heading, e.g. `'Editor'`. */
  context: string
  /**
   * A `when` clause, judged against the same context snapshot as commands. The
   * row is listed under "Active here" while it holds and under "Elsewhere"
   * otherwise. Absent, the row always holds, as a command with no `when` does.
   */
  when?: string
}

/**
 * A deep link that a module declares in `contributes.deepLinks`. A `:name`
 * segment of `pattern` captures that part of the link, and `:name` in the route
 * `to` is replaced by it, URI-encoded:
 * `{ pattern: 'notes/:id', to: '/apps/notes?id=:id' }`.
 *
 * @experimental
 */
export interface DeepLinkDecl {
  pattern: string
  to: string
}

/**
 * How much of the scope a surface accepts at once — the arity axis.
 *
 * - `exactly-one` — hand it one item.
 * - `one-tiled`   — hand it one item at a time; the frame tiles it across the
 *                   scope.
 * - `any`         — hand it the whole scope; it composes the result itself.
 *
 * A module does not tag this. It is DERIVED from what the module registered —
 * see `deriveScopeArity` in `useScopeCapability.ts` — and then narrowed by the
 * host's probe, under the rule `useScopeCapability.ts` rests on: reality
 * narrows a claim, a claim never widens reality.
 *
 * @experimental
 */
export type ScopeArity = 'exactly-one' | 'one-tiled' | 'any'

/**
 * Narrowest first, which is what makes {@link narrowerArity} an index compare.
 *
 * @experimental
 */
export const SCOPE_ARITIES: readonly ScopeArity[] = ['exactly-one', 'one-tiled', 'any']

/**
 * The narrower of two arities. Every place that narrows calls this, so
 * "reality narrows a claim, a claim never widens reality" cannot be spelled
 * two ways.
 *
 * @experimental
 */
export function narrowerArity(a: ScopeArity, b: ScopeArity): ScopeArity {
  return SCOPE_ARITIES.indexOf(a) <= SCOPE_ARITIES.indexOf(b) ? a : b
}

/**
 * Whether the scope is a dimension for this surface AT ALL — the question
 * prior to {@link ScopeArity}, and the one axis a manifest still declares by
 * hand, because no probe can rule on it: a host-process registry and a
 * genuinely scope-shaped read both reach the host through commands that take
 * no scope key.
 *
 * - `scoped`      — the surface reads the scope's items. What absence means,
 *                   and the only kind whose arity the shell reports on.
 * - `independent` — the scope is not one of this surface's dimensions; its
 *                   data belongs to the host, not to any item. The shell shows
 *                   no scope chrome over it whatever its arity resolves to.
 * - `manages`     — the surface IS the roster: it lists and edits the items
 *                   the scope is drawn from, so showing all of them is its job.
 *
 * The last two are silent for opposite reasons — one is off the axis, the
 * other owns it — so they stay two values and not one `unscoped`.
 *
 * @experimental
 */
export type ScopeKind = 'scoped' | 'independent' | 'manages'

/**
 * A module's (or sub-function's) scope declaration.
 *
 * `reads` is what makes the declaration checkable. It names the read
 * operations the surface actually issues — transport method names, or
 * `ScopedCommand` ids — in the vocabulary the HOST's scope probe understands
 * (see `setScopeProbe`). The frame never interprets a read id; it only asks
 * the probe whether that read can carry a scope, and compares the answer with
 * the module's claim. A declaration with no `reads` is unverifiable, and
 * reports itself as such rather than passing silently.
 *
 * @experimental
 */
export interface ScopeDecl {
  /**
   * Is the scope a dimension for this surface? Absent = `scoped` — see
   * {@link ScopeKind}. `independent` beside a non-empty `reads` is a
   * contradiction, and the resolver reports it as one.
   */
  kind?: ScopeKind
  /**
   * For a module that registers a stage card, a CEILING on the derived arity:
   * applied through `narrowerArity`, so a module whose registrations would
   * derive `any` may declare `accepts: 'exactly-one'` and be handed one item,
   * but no `accepts` ever widens what was registered. For a module that
   * registers none there is nothing to derive from, and this IS the claim —
   * still a claim, so the host's probe narrows it the same way. Absent, the
   * claim is `exactly-one`: most reads in a real backend take no scope
   * parameter, so "says nothing" must resolve to the honest answer rather
   * than the flattering one.
   */
  accepts?: ScopeArity
  /** Read ids the host's probe can rule on. Absent = the claim is unverifiable. */
  reads?: readonly string[]
  /** Shown verbatim in the UI when the claim is demoted to `exactly-one`. */
  note?: string
}

/**
 * A second level of the experience axis: one of the functions a module offers,
 * rendered as a centre-stage tab (the mock's `.etabs`).
 *
 * A module with no `subFunctions` is a single-view module and grows no tab
 * strip — the absence IS the declaration, matching every other
 * defaults-by-absence surface in the frame.
 *
 * @experimental
 */
export interface SubFunctionDecl {
  /** Unique within the module; also the `?fn=` query value and the test hook. */
  id: string
  title: string
  /** Lucide icon name (`i-lucide-*`). */
  icon?: string
  order?: number
  /**
   * Explicit route for this sub-function. Absent = the module's base route
   * with `?fn=<id>`, which is what keeps a sub-function deep-linkable and
   * reloadable without the module owning a route per tab.
   */
  to?: string
  /**
   * Per-sub-function scope claim. Absent = the module's. This granularity is
   * load-bearing: an experience is routinely scope-capable in most of its
   * functions and single-item in one of them, and a module-level claim would
   * have to lie about one or the other.
   */
  scope?: ScopeDecl
}

/**
 * An external prerequisite the host must provide (checked, not installed).
 *
 * @experimental
 */
export interface RequirementDecl {
  id: string
  title: string
  kind: 'binary' | 'service' | 'model'
  detail?: string
  /**
   * For `kind: 'model'`: the machine-actionable spec — a host model-store
   * pack id, or a tag its model runtime can pull. Neutral here (two opaque
   * strings); what checks or fetches them is the host's affair.
   */
  model?: { pack?: string; ollamaTag?: string }
}

/**
 * A registered module (a bundle of contributions). Framework-free plain
 * data. Every field a host's own manifest type declares is present-and-
 * compatible or optional here, so host manifests (e.g. the host's
 * `ExperienceManifest`, which derives from this type) remain assignable to
 * it.
 *
 * @experimental
 */
export interface ModuleManifest {
  /** Short unique id; also the default route/API prefix (`/apps/<id>`). */
  id: string
  title: string
  description?: string
  /** Lucide icon name (`i-lucide-*`), rendered via <UIcon>. */
  icon?: string
  version?: string
  /**
   * Explicit base route this module owns (e.g. `/apps/notes`). When absent,
   * the frame defaults it to `/apps/<id>` (see {@link moduleBaseRoute}). The
   * active-context resolver matches the current route against these bases.
   */
  baseRoute?: string
  /**
   * The module's functions, rendered as centre-stage tabs. Absent = a
   * single-view module (no tab strip).
   */
  subFunctions?: SubFunctionDecl[]
  /**
   * How much of the scope this module accepts, and the reads that make the
   * answer checkable. Absent = derived from the stage cards in `provides`, else
   * `exactly-one` — see {@link ScopeArity}. Checked,
   * not trusted: `useScopeCapability.ts` narrows what the declared reads cannot
   * support.
   */
  scope?: ScopeDecl
  /**
   * The **provides** side of the manifest: which subject shapes this module can
   * serve, and where. `requires` is the depends side; this is its counterpart,
   * and it is subject-typed rather than host-named — see `useCapabilities.ts`.
   *
   * Declared here so a module's capabilities are plain data the frame can
   * resolve before loading any module code, exactly like `nav` and `commands`.
   * A module may equally call `registerCapability()` at runtime; the two land
   * in the same resolution — but only THIS array is a claim about the module's
   * own reach, which is why `deriveScopeArity` reads it rather than the
   * registry (see `useScopeCapability.ts`).
   */
  provides?: CapabilityDecl[]
  /**
   * Which WINDOW MODES this module exists in. Absent = every mode.
   *
   * This is the coarse half of the window story: a module that is *about* the
   * whole scope — a scope-item manager, a cross-item comparison — declares
   * `windows: ['workbench']`, and in a focused window it then contributes no
   * nav row, no strip entry and no palette command, and its routes redirect
   * away. Not hidden: absent. The fine half is per-command
   * (`CommandContribution.windows`), for a module that is mostly fine in a
   * focused window but has one verb that is not.
   *
   * A module's `windows` is STAMPED onto each command it contributes that does
   * not declare its own, at {@link registerModule} time — so the two halves
   * cannot disagree, and a module absent from a window contributes nothing to
   * it however the command list is read.
   */
  windows?: readonly ShellWindowMode[]
  /**
   * Viewer permissions this module needs (not {@link requires}, which lists
   * host prerequisites); a failing module is absent, like `windows`.
   */
  requiresPermissions?: readonly Permission[]
  /**
   * Who draws the regions around this module's pages. Absent = `shell`: the
   * frame's scope column, browse column and experience strip, as for every
   * other module. `own`: the frame hands those regions to the module, which
   * draws its own navigation. See {@link ModuleLayout}.
   */
  layout?: ModuleLayout
  /** External prerequisites the host must provide. */
  requires?: RequirementDecl[]
  contributes?: {
    nav?: NavContribution[]
    commands?: CommandContribution[]
    extensions?: Record<string, ExtensionContribution[]>
    settings?: SettingsSectionDecl[]
    contextMenus?: Record<string, ContextMenuItemDecl[]>
    deepLinks?: DeepLinkDecl[]
    /** Tool panels shown as tabs in the frame's left, right or bottom region. */
    panels?: PanelContribution[]
    /**
     * Manual pages, assembled into the help surface as this module's chapter.
     * Shipped in the module's own layer so the documentation moves with the
     * feature it documents — see `useDocs.ts`.
     */
    docs?: DocPageDecl[]
  }
  /** Extension points this module opens for others to contribute into. */
  extensionPoints?: ExtensionPointDecl[]
  /**
   * Service keys this module needs. The module stays `PENDING`, contributing
   * nothing, until every key has a provider; replacing a provider restarts the
   * module. See {@link defineServiceKey}.
   */
  inject?: readonly ServiceKey<unknown>[]
  /**
   * Runs once the module's `inject` keys are provided, inside a Vue
   * `effectScope`. Everything it registers through `ctx` is withdrawn, in
   * reverse order, when the module unregisters or restarts; watchers and
   * computeds created in it die with the scope. May return a promise: the
   * module stays `LOADING` until it settles. A throw (or rejection) leaves the
   * module `FAILED`, with its partial registrations already withdrawn.
   */
  setup?: (ctx: ModuleContext) => void | Promise<void>
}

/**
 * Who draws a module's surrounding regions. `shell` keeps the frame's scope
 * column, browse column and experience strip (with its sub-function tabs).
 * `own` hides them while the module's route is active, so the module draws its
 * own navigation; the titlebar, aux column and status bar stay unless the
 * module's page claims them too (`claimShellChromeOverride`).
 *
 * @experimental
 */
export type ModuleLayout = 'shell' | 'own'

/**
 * A module's layout, `shell` when it declares none.
 *
 * @experimental
 */
export function moduleLayout(manifest: ModuleManifest | undefined): ModuleLayout {
  return manifest?.layout ?? 'shell'
}

/**
 * Identity helper for module authors — gives completion + type checking.
 * Neutral (no host-domain validation); a host may keep its own stricter
 * `defineExperience`-style helper and still register through this frame.
 *
 * @experimental
 */
export function defineModule(manifest: ModuleManifest): ModuleManifest {
  return manifest
}

// ── Base-route / active-context resolver ──

/**
 * The default base route the frame assigns a module lacking an explicit one.
 *
 * @experimental
 */
export function defaultBaseRoute(id: string): string {
  return `/apps/${id}`
}

/**
 * A module's effective base route: its explicit `baseRoute`, else `/apps/<id>`.
 *
 * @experimental
 */
export function moduleBaseRoute(manifest: ModuleManifest): string {
  return manifest.baseRoute ?? defaultBaseRoute(manifest.id)
}

// ── Module runtime: fibers, effects and services ──

/**
 * A typed handle for a service one module provides and others inject. The type
 * parameter is phantom: it exists only so `ctx.use(key)` returns `T`. Identity
 * is the key object itself, not its name, so two keys with the same name never
 * collide. Services are not a security boundary.
 *
 * @experimental
 */
export interface ServiceKey<T> {
  readonly name: string
  /** Phantom; never set. */
  readonly __service?: T
}

/**
 * Mint a service key. Keep the result in a module-level constant and share it.
 *
 * @experimental
 */
export function defineServiceKey<T>(name: string): ServiceKey<T> {
  return Object.freeze({ name })
}

/**
 * Where a module is in its life. `PENDING` is registered but waiting for its
 * `inject` keys (or restarting after a provider changed); `LOADING` is running
 * `setup`; `ACTIVE` contributes; `UNLOADING` is running disposers; `DISPOSED`
 * is gone (transient, the fiber is dropped right after); `FAILED` threw while
 * loading and holds nothing. `FAILED` is terminal: a provider change does not
 * retry it; unregister and register the module again to try once more.
 * Manifest contributions (nav, commands, extensions) are declarative and land
 * when `LOADING` starts, before `setup` runs, so an async `setup` contributes
 * while still `LOADING`.
 *
 * @experimental
 */
export type ModuleState = 'PENDING' | 'LOADING' | 'ACTIVE' | 'UNLOADING' | 'DISPOSED' | 'FAILED'

/**
 * One module's state as {@link useModuleStates} reports it.
 *
 * @experimental
 */
export interface ModuleStateInfo {
  id: string
  title: string
  state: ModuleState
  /** Why the module is `FAILED`. */
  error?: string
  /** Names of the injected service keys that have no provider yet; non-empty only while `PENDING`. */
  waitingOn: string[]
}

/**
 * What `registerModule` hands back.
 *
 * @experimental
 */
export interface ModuleHandle {
  readonly id: string
  /** The module's current state; `DISPOSED` once it is gone. */
  readonly state: ModuleState
  /** Same as `unregisterModule(id)`. */
  unregister(): void
}

/**
 * A context key owned by a module; see {@link ModuleContext.registerContextKey}.
 *
 * @experimental
 */
export interface ContextKeyHandle {
  set(value: ContextValue): void
  dispose(): void
}

/**
 * What `setup` receives. Every method records its undo on the module, so
 * unregistering (or restarting) it withdraws everything in reverse order. A call
 * after the module has unloaded throws: a late callback must not leak into a
 * module that is gone.
 *
 * @experimental
 */
export interface ModuleContext {
  readonly id: string
  /**
   * Run `fn` now; if it returns a function, that is the disposer. Returns a
   * function that runs the disposer early (once).
   */
  effect(fn: () => void | (() => void)): () => void
  /**
   * Throws if the command's `when` does not parse; the module then fails to load.
   * Like a manifest command, one that declares no `requires` gets the module's
   * {@link ModuleManifest.requiresPermissions}; so do settings sections and
   * context-menu rows registered here.
   */
  registerCommand(command: CommandContribution): () => void
  /**
   * Own a context key for `when` clauses (`terminalFocus`, ...). It is set to
   * `initial` now and removed when this module unloads. Dispose the handle to
   * remove it early; `set` after that is a no-op. Throws if another module
   * already owns the key.
   */
  registerContextKey(key: string, initial: ContextValue): ContextKeyHandle
  /**
   * Own a context key that is true while focus is in an element `predicate`
   * accepts (`useFocusedElement.ts`), false otherwise. Removed when this module
   * unloads, or by the returned function.
   */
  registerFocusKey(key: string, predicate: (el: Element) => boolean): () => void
  registerExtension(point: string, contribution: ExtensionContribution): () => void
  /** Add a panel tab to the frame's region; withdrawn when this module unloads. */
  registerPanel(panel: PanelContribution): () => void
  registerSettings(section: SettingsSectionDecl): () => void
  registerContextMenu(targetType: string, items: ContextMenuItemDecl[]): () => void
  registerDeepLink(pattern: string, to: string): () => void
  /** List chords handled outside the dispatcher in the shortcuts panel; see {@link ShortcutDecl}. */
  registerShortcuts(rows: readonly ShortcutDecl[]): () => void
  /**
   * Provide a service. Replacing an existing provider restarts every module
   * that injects the key. Withdrawn when this module unloads.
   */
  provide<T>(key: ServiceKey<T>, impl: T): () => void
  /** The provider's value. Throws if nothing provides the key. */
  use<T>(key: ServiceKey<T>): T
}

interface PlatformState {
  /** Loaded modules' manifests (kept named `experiences` for host/caller continuity). */
  experiences: ModuleManifest[]
  commands: CommandContribution[]
  extensions: Record<string, ExtensionContribution[]>
  panels: PanelContribution[]
}

// SPA-only singleton (ssr: false everywhere). One store per app instance.
const state = reactive<PlatformState>({
  experiences: [],
  commands: [],
  extensions: {},
  panels: [],
})

interface Fiber {
  manifest: ModuleManifest
  info: ModuleStateInfo
  /** Bumped on every unload and on `fail` (both unwind), so a stale context or a stale async `setup` can tell. */
  epoch: number
  disposers: Array<() => void>
  scope?: ReturnType<typeof effectScope>
}

/** Registration order is insertion order. Not reactive; {@link moduleInfo} is. */
const fibers = new Map<string, Fiber>()
const moduleInfo = reactive<Record<string, ModuleStateInfo>>({})
const services = shallowReactive(new Map<ServiceKey<unknown>, { impl: unknown; owner: string }>())

function missingKeys(fiber: Fiber): ServiceKey<unknown>[] {
  return (fiber.manifest.inject ?? []).filter((key) => !services.has(key))
}

function isThenable(value: unknown): value is PromiseLike<void> {
  return typeof (value as PromiseLike<void> | undefined)?.then === 'function'
}

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Remove one element by identity, if present. */
function removeItem<T>(list: T[], item: T): void {
  const index = list.indexOf(item)
  if (index !== -1) list.splice(index, 1)
}

/** Context keys a module owns, by key. A second owner is refused, so one module's dispose cannot delete another's key. */
const contextKeyOwners = new Map<string, string>()

/**
 * The id of the module that owns a context key, if one does.
 *
 * @experimental
 */
export function contextKeyOwner(key: string): string | undefined {
  return contextKeyOwners.get(key)
}

function makeContext(fiber: Fiber, epoch: number): ModuleContext {
  const id = fiber.manifest.id
  const record = (dispose: () => void): (() => void) => {
    if (fiber.epoch !== epoch) {
      dispose()
      throw new Error(`[frame] module ${id} is no longer loaded`)
    }
    let done = false
    const once = () => {
      if (done) return
      done = true
      removeItem(fiber.disposers, once)
      dispose()
    }
    fiber.disposers.push(once)
    return once
  }
  const ctx: ModuleContext = {
    id,
    effect(fn) {
      if (fiber.epoch !== epoch) throw new Error(`[frame] module ${id} is no longer loaded`)
      // Run inside the module's scope so a watcher or computed made here, even
      // after an `await` in an async `setup`, dies with the module. A raw `watch`
      // after an `await` is not in the scope; wrap it in `ctx.effect`.
      const dispose = fiber.scope ? fiber.scope.run(fn) : fn()
      return record(typeof dispose === 'function' ? dispose : () => {})
    },
    registerCommand(command) {
      if (command.when !== undefined) parseWhen(command.when)
      const stamped = withModuleRequires(command, fiber.manifest)
      if (state.commands.some((c) => c.id === command.id)) {
        console.warn(
          `[frame] command ${command.id} is already registered; module ${id} adds a second`,
        )
      }
      state.commands.push(stamped)
      return record(() => removeItem(state.commands, stamped))
    },
    registerContextKey(key, initial) {
      const store = useContextKeys()
      const holder = contextKeyOwners.get(key)
      if (holder !== undefined) {
        throw new Error(`[frame] context key ${key} is already owned by module ${holder}`)
      }
      contextKeyOwners.set(key, id)
      store.set(key, initial)
      let disposed = false
      const release = record(() => {
        disposed = true
        contextKeyOwners.delete(key)
        store.set(key, undefined)
      })
      return {
        set: (value) => {
          if (fiber.epoch !== epoch) throw new Error(`[frame] module ${id} is no longer loaded`)
          // After an early dispose the key is withdrawn; a late set must not bring it back.
          if (disposed) return
          store.set(key, value)
        },
        dispose: release,
      }
    },
    registerFocusKey(key, predicate) {
      const handle = ctx.registerContextKey(key, false)
      return record(followFocusKey(predicate, handle.set, handle.dispose))
    },

    registerExtension(point, contribution) {
      const entry = {
        ...contribution,
        from: id,
        component: markRaw(contribution.component as object),
      }
      state.extensions[point] ??= []
      state.extensions[point].push(entry)
      return record(() => {
        const list = state.extensions[point]
        if (!list) return
        removeItem(list, entry)
        if (list.length === 0) delete state.extensions[point]
      })
    },
    registerPanel(panel) {
      if (state.panels.some((existing) => existing.id === panel.id)) {
        throw new Error(`[frame] panel ${panel.id} is already registered (module ${id})`)
      }
      if (panel.detachable && (!panel.serialize || !panel.restore)) {
        throw new Error(
          `[frame] panel ${panel.id} is detachable but lacks serialize and restore (module ${id})`,
        )
      }
      const entry = { ...panel, from: id, component: markRaw(panel.component as object) }
      state.panels.push(entry)
      return record(() => removeItem(state.panels, entry))
    },
    registerSettings: (section) =>
      record(registerSettings(withModuleRequires(section, fiber.manifest))),
    registerContextMenu: (targetType, items) =>
      record(
        registerContextMenu(
          targetType,
          items.map((item) => withModuleRequires(item, fiber.manifest)),
        ),
      ),
    registerDeepLink: (pattern, to) => record(registerDeepLink(pattern, to)),
    registerShortcuts: (rows) => record(registerShortcuts(id, rows)),
    provide(key, impl) {
      if (fiber.epoch !== epoch) throw new Error(`[frame] module ${id} is no longer loaded`)
      const replaced = services.has(key)
      services.set(key, { impl, owner: id })
      const withdraw = record(() => {
        const current = services.get(key)
        // A later provider may have replaced this one; its entry is not ours to drop.
        if (current?.owner !== id || current.impl !== impl) return
        services.delete(key)
        restartDependents(key, id)
      })
      if (replaced) restartDependents(key, id)
      else if (fiber.info.state === 'ACTIVE') settle()
      return withdraw
    },
    use<T>(key: ServiceKey<T>): T {
      const entry = services.get(key)
      if (!entry) throw new Error(`[frame] no provider for service ${key.name} (needed by ${id})`)
      return entry.impl as T
    },
  }
  return ctx
}

/**
 * Register the manifest's contributions through `ctx`, stamping the module's
 * `windows` onto its commands (`ctx` stamps `requiresPermissions`).
 */
function applyManifest(manifest: ModuleManifest, ctx: ModuleContext): void {
  ctx.effect(() => {
    state.experiences.push(manifest)
    return () => removeItem(state.experiences, manifest)
  })
  for (const command of manifest.contributes?.commands ?? []) {
    ctx.registerCommand(
      manifest.windows !== undefined && command.windows === undefined
        ? { ...command, windows: manifest.windows }
        : command,
    )
  }
  for (const [point, contributions] of Object.entries(manifest.contributes?.extensions ?? {})) {
    for (const contribution of contributions) ctx.registerExtension(point, contribution)
  }
  for (const panel of manifest.contributes?.panels ?? []) ctx.registerPanel(panel)
  for (const section of manifest.contributes?.settings ?? []) ctx.registerSettings(section)
  for (const [targetType, items] of Object.entries(manifest.contributes?.contextMenus ?? {})) {
    ctx.registerContextMenu(targetType, items)
  }
  for (const decl of manifest.contributes?.deepLinks ?? []) {
    ctx.registerDeepLink(decl.pattern, decl.to)
  }
  // The module's own title becomes its chapter heading, so a manual cannot
  // name a chapter something the nav does not call it.
  for (const page of manifest.contributes?.docs ?? []) {
    ctx.effect(() => registerDoc(manifest.id, manifest.title, page))
  }
}

/** Run a fiber's disposers newest first, then its scope. One failing disposer does not stop the rest. */
function unwind(fiber: Fiber): void {
  fiber.epoch++
  const pending = fiber.disposers.splice(0).reverse()
  for (const dispose of pending) {
    try {
      dispose()
    } catch (error) {
      console.error(`[frame] disposer of module ${fiber.manifest.id} failed: ${message(error)}`)
    }
  }
  fiber.scope?.stop()
  fiber.scope = undefined
}

/** `UNLOADING`, run the disposers, then either `PENDING` (a restart) or gone. */
function unload(fiber: Fiber, next: 'PENDING' | 'DISPOSED'): void {
  fiber.info.state = 'UNLOADING'
  unwind(fiber)
  if (next === 'PENDING') {
    fiber.info.state = 'PENDING'
    return
  }
  fiber.info.state = 'DISPOSED'
  fibers.delete(fiber.manifest.id)
  delete moduleInfo[fiber.manifest.id]
}

/** Send every loaded module that injects `key` (other than `exceptId`) back to `PENDING`, then retry. */
function restartDependents(key: ServiceKey<unknown>, exceptId: string): void {
  for (const fiber of [...fibers.values()]) {
    const { state: current } = fiber.info
    if (fiber.manifest.id === exceptId || (current !== 'LOADING' && current !== 'ACTIVE')) continue
    if (fiber.manifest.inject?.includes(key)) unload(fiber, 'PENDING')
  }
  settle()
}

function fail(fiber: Fiber, error: unknown): void {
  unwind(fiber)
  fiber.info.error = message(error)
  fiber.info.state = 'FAILED'
  console.error(`[frame] module ${fiber.manifest.id} failed to load: ${message(error)}`)
}

function loaded(fiber: Fiber): void {
  fiber.info.state = 'ACTIVE'
  // What it provided may be what a sibling was waiting for.
  settle()
}

/** `PENDING` to `LOADING` to `ACTIVE` (or `FAILED`), when every injected key has a provider. */
function activate(fiber: Fiber): void {
  if (fiber.info.state !== 'PENDING' || missingKeys(fiber).length > 0) return
  fiber.info.state = 'LOADING'
  fiber.info.error = undefined
  const epoch = fiber.epoch
  const ctx = makeContext(fiber, epoch)
  // Detached: the module's lifetime is its own, not that of whichever component
  // happened to be rendering when it registered.
  const scope = effectScope(true)
  fiber.scope = scope
  let pending: void | Promise<void> = undefined
  try {
    scope.run(() => {
      applyManifest(fiber.manifest, ctx)
      pending = fiber.manifest.setup?.(ctx)
    })
  } catch (error) {
    fail(fiber, error)
    return
  }
  if (isThenable(pending)) {
    // `unload` bumps the epoch, so a setup that settles after its module left says nothing.
    pending.then(
      () => {
        if (fiber.epoch === epoch) loaded(fiber)
      },
      (error: unknown) => {
        if (fiber.epoch === epoch) fail(fiber, error)
      },
    )
    return
  }
  loaded(fiber)
}

let settling = false
let settleAgain = false

/** Activate every `PENDING` module whose keys are now provided, until none changes. */
function settle(): void {
  if (settling) {
    settleAgain = true
    return
  }
  settling = true
  try {
    do {
      settleAgain = false
      for (const fiber of [...fibers.values()]) activate(fiber)
    } while (settleAgain)
  } finally {
    settling = false
  }
}

function handleFor(id: string): ModuleHandle {
  return {
    id,
    get state() {
      return moduleInfo[id]?.state ?? 'DISPOSED'
    },
    unregister: () => {
      unregisterModule(id)
    },
  }
}

/**
 * Registers one module and starts its fiber. Called once from each module
 * layer's register plugin at boot (layer order), so by first render the
 * registries are complete; a module with no `inject` and a synchronous `setup`
 * is `ACTIVE` when this returns. Everything is reactive and reversible, so a
 * runtime loader can call it after boot and {@link unregisterModule} later.
 *
 * @experimental
 */
export function registerModule(manifest: ModuleManifest): ModuleHandle {
  if (fibers.has(manifest.id)) {
    console.warn(`[frame] duplicate module id ignored: ${manifest.id}`)
    return { id: manifest.id, state: 'DISPOSED', unregister: () => {} }
  }
  // `provides` components get the same `markRaw` treatment as extension-point
  // components, and for the same reason: the manifest is about to enter a
  // `reactive` store, and a Vue component made reactive costs a deep proxy and
  // a console warning. Rebuilt on a copy so the caller's manifest object is
  // left alone.
  if (manifest.provides?.length) {
    manifest = { ...manifest }
    manifest.provides = manifest.provides!.map((decl) =>
      decl.component ? { ...decl, component: markRaw(decl.component as object) } : decl,
    )
  }
  moduleInfo[manifest.id] = {
    id: manifest.id,
    title: manifest.title,
    state: 'PENDING',
    waitingOn: [],
  }
  const fiber: Fiber = {
    manifest,
    info: moduleInfo[manifest.id]!,
    epoch: 0,
    disposers: [],
  }
  fibers.set(manifest.id, fiber)
  activate(fiber)
  return handleFor(manifest.id)
}

/**
 * Withdraws a module: runs its recorded disposers newest first, drops its
 * contributions, and restarts nothing but the modules that injected a service
 * it provided (they go back to `PENDING`). Returns false for an unknown id.
 *
 * @experimental
 */
export function unregisterModule(id: string): boolean {
  const fiber = fibers.get(id)
  if (!fiber) return false
  unload(fiber, 'DISPOSED')
  return true
}

/**
 * Unregister every module, last registered first. For shutdown and for tests' teardown.
 *
 * @experimental
 */
export function disposeModules(): void {
  for (const id of [...fibers.keys()].reverse()) unregisterModule(id)
}

/**
 * Every registered module's state, in registration order.
 *
 * @experimental
 */
export function useModuleStates() {
  return computed<ModuleStateInfo[]>(() =>
    Object.values(moduleInfo).map((info) => {
      const fiber = fibers.get(info.id)
      return {
        ...info,
        waitingOn: info.state === 'PENDING' && fiber ? missingKeys(fiber).map((k) => k.name) : [],
      }
    }),
  )
}

/** Stamp the module's permissions onto a contribution that declares none. */
function withModuleRequires<T extends { requires?: readonly Permission[] }>(
  contribution: T,
  manifest: ModuleManifest,
): T {
  return manifest.requiresPermissions !== undefined && contribution.requires === undefined
    ? { ...contribution, requires: manifest.requiresPermissions }
    : contribution
}

/**
 * Everything the loaded modules and the frame registered, as one reactive
 * store: `experiences` (the module manifests), `commands`, `extensions` and
 * `panels`.
 *
 * It is not filtered by what the viewer may do or by window. To draw or run
 * contributions, read the filtered lists instead, such as
 * {@link useExtensionPoint}, {@link usePanels} and `useWindowCommands`.
 *
 * @experimental
 */
export function useContributions() {
  return state
}

/**
 * Back-compat alias for internal/host callers of `usePlatform()`.
 *
 * @experimental
 */
export const usePlatform = useContributions

/**
 * Does the viewer hold what the contributing module requires? A module the
 * viewer may not use still loads, and panels and extension contributions carry
 * no `requires` of their own, so their readers filter here. A contribution
 * stamped with a module the registry no longer knows is refused.
 */
function contributorPermitted(from: string | undefined): boolean {
  if (from === undefined) return true
  const fiber = fibers.get(from)
  return fiber !== undefined && modulePermitted(fiber.manifest)
}

/**
 * Contributions for one extension point the viewer may see, stably ordered.
 *
 * @experimental
 */
export function useExtensionPoint(point: string) {
  return computed(() =>
    (state.extensions[point] ?? [])
      .filter((contribution) => contributorPermitted(contribution.from))
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
  )
}

/**
 * Every panel the viewer may see, in registration order.
 *
 * @experimental
 */
export function permittedPanels(): PanelContribution[] {
  return state.panels.filter((panel) => contributorPermitted(panel.from))
}

/**
 * Panels for one region the viewer may see, ordered by `order` and then registration.
 * `locationOf` names where a panel sits now; it defaults to the location the contribution
 * declared, and the regions pass the user-aware one (`effectiveLocation`).
 *
 * @experimental
 */
export function usePanels(
  location: PanelContribution['location'],
  locationOf: (panel: PanelContribution) => PanelContribution['location'] = (p) => p.location,
) {
  return computed(() =>
    permittedPanels()
      .filter((panel) => locationOf(panel) === location)
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
  )
}

/**
 * Does this module exist in this window mode? Pure, and the one rule both the
 * nav accessors and the frame's route guard consult.
 *
 * @experimental
 */
export function moduleVisibleInWindow(manifest: ModuleManifest, mode: ShellWindowMode): boolean {
  return manifest.windows === undefined || manifest.windows.includes(mode)
}

/**
 * Does the viewer hold what this module requires? Reactive via `can`.
 *
 * @experimental
 */
export function modulePermitted(manifest: ModuleManifest): boolean {
  return permitted(manifest.requiresPermissions)
}

/**
 * Every loaded module's nav rows the viewer may see, ordered.
 *
 * `mode` filters to the modules that exist in a window of that mode; omitting
 * it skips that filter. Rendering call sites go through
 * `useWindowNav()` (in `useShellWindow.ts`) rather than passing the mode by
 * hand.
 *
 * @experimental
 */
export function useNav(mode?: ShellWindowMode) {
  return computed(() =>
    state.experiences
      .filter((e) => mode === undefined || moduleVisibleInWindow(e, mode))
      .filter(modulePermitted)
      .flatMap((e) => e.contributes?.nav ?? [])
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
  )
}

/**
 * The same rows {@link useNav} returns, each stamped with its owner, which the
 * experience strip needs to find a module's sub-functions and scope claim.
 * A separate accessor so `useNav`'s row type, which every host renders, stays
 * unchanged.
 *
 * @experimental
 */
export function useOwnedNav(mode?: ShellWindowMode) {
  return computed(() =>
    state.experiences
      .filter((module) => mode === undefined || moduleVisibleInWindow(module, mode))
      .filter(modulePermitted)
      .flatMap((module) =>
        (module.contributes?.nav ?? []).map((row) => ({
          ...row,
          moduleId: module.id,
          isBase: row.to === moduleBaseRoute(module),
        })),
      )
      .sort((a, b) => (a.order ?? 0) - (b.order ?? 0)),
  )
}

/**
 * A loaded (`LOADING` or `ACTIVE`) module by id, or undefined.
 *
 * @experimental
 */
export function findModule(id: string | undefined): ModuleManifest | undefined {
  if (!id) return undefined
  return state.experiences.find((module) => module.id === id)
}

/**
 * A module's sub-functions, stably ordered. Empty for a single-view module.
 *
 * @experimental
 */
export function moduleSubFunctions(module: ModuleManifest | undefined): SubFunctionDecl[] {
  if (!module?.subFunctions?.length) return []
  return [...module.subFunctions].sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
}

/**
 * A sub-function's effective route: its explicit `to`, else `<base>?fn=<id>`.
 *
 * `carry` is query the destination must keep — the view's narrowing, so a tab
 * click does not silently re-point the stage at another scope item. Applied
 * through `withQuery`, so an explicit `to` that already carries a query gets
 * the right separator instead of a second hand-rolled one.
 *
 * @experimental
 */
export function subFunctionRoute(
  module: ModuleManifest,
  fn: SubFunctionDecl,
  carry?: Record<string, string>,
): string {
  const base = fn.to ?? withQuery(moduleBaseRoute(module), { fn: fn.id })
  return carry ? withQuery(base, carry) : base
}

/**
 * The active module id for a route: the loaded module whose (explicit or
 * defaulted) base route is a segment-wise prefix of `path`. When several
 * match, the longest base wins (nested modules disambiguate). A module with no
 * explicit `baseRoute` resolves under `/apps/<id>` (see {@link defaultBaseRoute}).
 *
 * @experimental
 */
export function activeModuleId(path: string): string | undefined {
  let best: { id: string; base: string } | undefined
  for (const module of state.experiences) {
    const base = moduleBaseRoute(module)
    const matches = path === base || path.startsWith(base.endsWith('/') ? base : `${base}/`)
    if (matches && (!best || base.length > best.base.length)) {
      best = { id: module.id, base }
    }
  }
  return best?.id
}
