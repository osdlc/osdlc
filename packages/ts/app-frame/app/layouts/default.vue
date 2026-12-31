<script setup lang="ts">
// `focusRingCompact` is a design-system auto-import: no explicit import at
// runtime, and declared for the typechecker in types/design-system.d.ts.
// A host's DS layer supplies it — packages/ts/ui/app/utils/dsSemantics.ts.
import { useSlots } from 'vue'
import { PaneGroup, createPaneIndicatorPreference, type PaneConfig } from '@osdlc/panes-vue'
import '@osdlc/panes-vue/style.css'
import { chromeTintStyle, useChromeTint } from '../composables/useChromeTint'
import { useExperienceStrip, useExperienceStripEnabled } from '../composables/useExperienceStrip'
import { useShellChrome, useShellRegions, useWindowActive } from '../composables/useShellChrome'
import { useShellChromeOverride } from '../composables/useShellChromeOverride'
import { PANEL_SIDE_PANES, usePanelCommands, usePanelRegion } from '../composables/usePanelRegion'
import { PANEL_TAB_TARGET, useViewCommands, useViewDetachKey } from '../composables/useViewCommands'
import { useNarrowWindow } from '../composables/useNarrowWindow'
import { useWindowOverlayTitlebar } from '../composables/useWindowOverlayTitlebar'

// Read ONCE, on purpose: which regions this host claims is a property of the
// host's app.vue, not of any page, so it is settled before the first render.
const slots = useSlots()
const appConfig = useAppConfig()
// ── A window that IS a detached surface renders no workbench.
//
// The settings window is OS-decorated and holds one surface, so the whole
// command deck below it — experience axis, panes, status bar, ⌘K palette — is
// not hidden in it, it is never mounted. That is the same "absent, not hidden"
// rule a focused window applies to the scope column, one level up: what a
// window IS decides what it HAS. Read once, like every other window property;
// nothing can change it short of opening a different window.
const isSurfaceWindow = useIsSurfaceWindow()
const nav = useWindowNav()
const route = useRoute()
const paletteOpen = useCommandPaletteOpen()
const sidebarCollapsed = ref(false)

// ── The chrome gates: what SHAPE each region takes.
//
// Read here, once, for the same reason the strip's own opt-in is: `appConfig`
// is a property of the host's build, not of any page. Every default reproduces
// the ungated rendering, so a product that declares nothing is untouched and a
// product can move one region at a time from its own `nuxt.config.ts`.
//
// The gates are threaded three ways, and which one a region uses is decided by
// where the rule has to land:
//   - a PROP, where the region is a chrome component that owns its own styles
//     (`ShellTitlebar`, `ShellExperienceRail`, `ShellContextDock`);
//   - a data attribute on `.pane-host`, where the rule has to reach INTO the
//     panes package's own elements (the source list and the inset stage);
//   - a `v-if`, where the gate chooses whether a region exists at all (the
//     status bar, which is mounted at `full` and absent at `quiet` and `off`).
const chrome = useShellChrome()
const sourceList = computed(() => chrome.value.sidebar === 'source-list')
// A source list's selection is accent-tinted while the window is frontmost and
// grey while it is not. Nothing else in the frame asks the
// question, so the listener is wired only when the gate is on.
const windowActive = useWindowActive(sourceList.value)

// ── The experience axis: strip/rail, or the 256px sidebar.
//
// The experience strip REPLACES the app sidebar. The measurement that forced
// it: at 1440px the sidebar (256) plus the scope pane (258) plus Navigation
// (250) left ~660px for the stage, and the mocks have no app sidebar at all —
// their experience axis is a titlebar strip or a 46px icon rail.
//
// It is OPT-IN: a host adopts the strip by setting
// `appConfig.shell.experienceStrip: true` (the host's shell and SDF do).
// Absence keeps the sidebar and every slot around it, `#sidebar-header`
// included, which the strip has nowhere to put.
//
// The three states, and what occupies DsAppShell's `sidebar` region in each:
//   strip off            → <DsSidebar>, unchanged
//   strip on, position=top  → nothing (the axis is in the titlebar)
//   strip on, position=rail → <ShellExperienceRail>, 46px
//
// A page may hide the strip while it is mounted (`claimShellChromeOverride`);
// the slot it occupied then stays empty rather than falling back to DsSidebar.
const stripEnabled = useExperienceStripEnabled()
const stripPosition = useExperienceStrip()
const chromeOverride = useShellChromeOverride()
const showSidebar = computed(() => !stripEnabled.value)
// The window regions (`appConfig.shell.chrome.profile`) can switch the whole
// axis off: a one-experience product has no other experience to navigate to.
const regions = useShellRegions()
const showRail = computed(
  () =>
    stripEnabled.value &&
    regions.value.strip &&
    stripPosition.value === 'rail' &&
    !chromeOverride.value.hideStrip,
)
const showTopStrip = computed(
  () =>
    stripEnabled.value &&
    regions.value.strip &&
    stripPosition.value === 'top' &&
    !chromeOverride.value.hideStrip,
)

// Whether the host's native window draws an OS overlay title bar — a
// separate axis from the strip/rail placement above. See
// `useWindowOverlayTitlebar`, which also gates it on the MAIN workbench window:
// a focused/surface window opens OS-decorated and must not reserve the inset.
//
// Two spellings reach the same fact. `appConfig.shell.overlayTitlebar` says it
// on its own; `chrome.titlebar: 'merged'` implies it, because a
// product only asks for the merged bar alongside `titleBarStyle: "Overlay"`.
// What each governs afterwards differs — the inset and the drag are this flag's,
// the bar's 52px proportions are the gate's — so they stay two props on
// `ShellTitlebar`.
const overlayTitlebar = useWindowOverlayTitlebar()

function isActive(to: string) {
  // `samePath`, not `===`: the built SPA serves `/settings/` where the code
  // says `/settings`. See app/utils/routes.ts.
  return samePath(route.path, to)
}

// Single global keydown dispatcher. ⌘K is an ordinary keybinding-carrying
// command (shell.commandPalette, registered by command-palette.client.ts).
useKeybindings()

// ── Layout-hosted pane group.
// The pane group lives here, in the layout, rather than inside any page. Because
// the layout instance persists across route changes (only <NuxtPage> swaps), the
// single PaneGroup + its controller survive navigation, so pane widths and
// collapsed state persist within an experience. `main` holds the routed
// page; `secondary`/`aux` are PaneOutlets fed by the registry a descendant page
// fills through <PaneContent> — slots only flow ancestor→child, so the registry
// is the channel a page uses to reach these layout-owned regions.
const paneRegistry = providePaneRegistry()
// The stacking registry beside it: a region a filler claims through
// <PaneSection> holds an ordered LIST of named, collapsible sections rather
// than one render fn. Only `secondary` mounts a stack (below); `main` and
// `aux` keep the single-filler contract untouched.
const paneSections = providePaneSections()
// A side region is present only when a page has registered content for it. These
// drive the empty-rail hiding below: single-column experiences register
// nothing, so their rails collapse away. Reading a (possibly-absent) key on the
// reactive registry tracks it, so these recompute when a page registers/clears.
const hasPageSecondary = computed(() => Boolean(paneRegistry.content.secondary))

// ── The `secondary` region has THREE fillers, and stacks the third.
//
// A host claims it for a persistent browse column by passing a `#browse` slot —
// the same opt-in idiom as `#scope`, decided once by the host's app.vue. The
// mock's four columns (vaults · browse · stage · context) map 1:1 onto the
// four panes this layout has always configured, so the browse column costs the
// width budget NOTHING it was not already paying: `secondary` is in the pane
// array whether or not anything fills it, and `enforceConstraints` counts it
// either way.
//
// The third filler is the SECTION STACK, and it is the one that lets several
// things share the column instead of competing for it: anything that registers
// through `<PaneSection>` — the host's browse slot, a page's own rail, a git
// panel — becomes one collapsible section of `<PaneSectionStack>`.
//
// Precedence, unchanged where it already applied: a PAGE that registers
// `secondary` through `<PaneContent>` wins outright, because an explicit
// single-filler registration is a deliberate claim on the whole region. The
// stack takes the region otherwise. A browse column that registers nothing
// still draws in place, exactly as before.
const hasBrowse = Boolean(slots.browse)
const secondarySections = computed(() => sectionsOf(paneSections.sections, 'secondary'))
const hasSections = computed(() => secondarySections.value.length > 0)
const hasSecondary = computed(() => hasPageSecondary.value || hasSections.value || hasBrowse)

// ── The `aux` region has TWO fillers, and one of them is the frame's own.
//
// `<ShellContextDock>` renders whatever `resolve(subject, 'panel')` returns,
// and resolution is empty on a route where no module offers a panel for the
// current subject — so the region is hidden exactly when there is nothing to
// show, through the same `pane-host--empty-aux` rule rather than a second
// mechanism for the same idea.
//
// Precedence, matching `#titlebar-center`: a PAGE that registers `aux` content
// through `<PaneContent region="aux">` wins outright. An explicit registration
// from the page is a deliberate claim on the region; the dock is a frame
// default that fills it when nobody else did.
const dockPanels = useCapabilityResolution('panel')
const hasPageAux = computed(() => Boolean(paneRegistry.content.aux))
const hasAux = computed(() => hasPageAux.value || dockPanels.value.length > 0)

// ── The centre stage's second filler: the frame composing a `one-tiled` view.
//
//  When the view on screen accepts one item at a time and the scope
// holds several, the shell renders the view once PER item rather than picking
// one and saying so — `<ShellStageCards>` in place of the routed page.
//
// `useStageScopeCapability()` is the ONE per-view resolution, and
// `<ShellScopeNotice>` reads the same one: the banner and the stage cannot
// resolve different capabilities for a single view, so "no banner over a tiled
// stage" is structural rather than two computations agreeing by luck. Read
// `arity` and `kind` and nothing else from it.
const stageCards = useStageCards()
const stageCapability = useStageScopeCapability()
const activeScope = useActiveScope()

// All three conjuncts matter, and the middle one is the deliberate choice: a
// `one-tiled` view at a scope of ONE renders its own routed page, exactly as
// today, and starts tiling when a second item joins. Tiling a single item
// would make an experience's own page unreachable in the workbench.
const tiled = computed(
  () =>
    stageCards.value.length > 0 &&
    activeScope.value.length > 1 &&
    stageCapability.value.arity === 'one-tiled',
)

// The base pane set is fixed for the life of the (persistent) group —
// @osdlc/panes-vue builds its controller once from this array, so it must NOT
// change reactively (that would rebuild the controller and drop widths/collapse).
// Regions that nothing fills are hidden via CSS, not removed from the group
// (see <style>).
//
// ── Why both side panes pin `indicator: 'tab'`.
// @osdlc/panes-vue defaults a collapsed pane to `spine` — a 13px strip whose only
// cue is a ~7px chevron. That is right for the package, but not for THIS shell,
// where each side pane docks straight against app chrome: `secondary` sits
// immediately right of the 256px sidebar, `aux` against
// the window edge. The indicator paints `--ds-bg-rail`, which in the host's
// palette is a hair off both `--ds-bg-base` and the sidebar's own ground, so a
// 13px spine reads as a *border* — the pane looks gone, not folded, and nothing
// says what is folded there. `tab` (21px, rotated title) restores the naming the
// old 44px rail carried, at a third of the width.
//
// This is app configuration, deliberately: `PaneConfig.indicator` is the
// public per-pane layer of the precedence chain (override → user setting →
// PANE CONFIG → group default → package default), so the package default stays
// `spine` for everyone else. Do not "simplify" these away to inherit the
// default — that silently reintroduces the invisible-seam bug, and
//  asserts the
// resolution and will fail.

// ── The scope region: opt-in, and absent when it is not taken up.
//
// A host claims the leftmost column by passing a `#scope` slot to
// <NuxtLayout> — the same host-injection idiom as `#sidebar-header`, and the
// same one the host's app.vue already uses. Fill it with <ScopeItemPane>
// (and `#scope-collapsed` with <ScopeItemRail>) and the workbench grows its
// vault column; pass neither and the layout has no scope column at all.
//
// The pane is left OUT of the array entirely rather than hidden with CSS the
// way an unregistered `secondary`/`aux` is. Those two must stay in the array
// because a PAGE registers their content at runtime and the controller's pane
// set is fixed at construction — a reactive array would rebuild the controller
// and drop every width. Slot presence is not reactive: it is decided once, by
// the host's own app.vue, before this setup runs. So the region can be omitted
// outright, which is strictly better than hiding it — a non-adopting host gets
// no DOM, no persistence key, and no claim on the layout's width budget
// (`enforceConstraints` counts a configured pane whether or not it is visible).
// A page may still hide a present scope column at runtime (`hideScope`, below).
const hasScope = Boolean(slots.scope)
const hasScopeRail = Boolean(slots['scope-collapsed'])

const basePanes: PaneConfig[] = [
  // 258px expanded / 56px collapsed are the mock's `.vpane` / `.vmini`.
  // `collapsedWidth` only when the host supplied a rail: it outranks the
  // indicator's own width, so setting it without a rail would leave a 56px
  // strip holding a 21px tab.
  ...(hasScope
    ? [
        {
          id: 'scope',
          mode: 'resizable',
          width: 258,
          minWidth: 220,
          collapsible: true,
          ...(hasScopeRail ? { collapsedWidth: 56 } : {}),
          title: 'Scope',
          indicator: 'tab',
          focusRing: false,
        } satisfies PaneConfig,
      ]
    : []),
  {
    id: 'secondary',
    mode: 'resizable',
    // ONE width for the region, whichever filler holds it. Sizing it per filler
    // was tried and reverted: the pane set is built once, before any route is
    // known, so a per-filler width silently re-sizes the `Navigation` rail of
    // every page that registers its own content too — a page's rail must not
    // change width because the HOST happens to offer a browse column.
    //
    // The source-list gate is the one thing that does move it, and it is not a
    // filler: it is the HOST saying what this region IS for the whole product,
    // decided before the first render, so the "built once" rule holds. macOS
    // source lists run 220–260px; 240 is the study's.
    width: sourceList.value ? 240 : 250,
    minWidth: sourceList.value ? 220 : 200,
    collapsible: true,
    title: 'Navigation',
    indicator: 'tab',
    focusRing: false,
  },
  // The side panel regions are panes of their own, declared here because
  // the pane set is fixed; a region with no panel is hidden through the
  // controller (`usePanelRegion`), never removed. Their size is the region's,
  // persisted under its own key, so the per-experience persistence below skips them.
  PANEL_SIDE_PANES.left,
  // `keepMounted`: a side region's maximize takes `main` out of layout without
  // unmounting the stage inside it.
  { id: 'main', mode: 'flex', minWidth: 360, focusRing: false, keepMounted: true },
  PANEL_SIDE_PANES.right,
  {
    id: 'aux',
    mode: 'resizable',
    width: 300,
    minWidth: 200,
    collapsible: true,
    side: 'end',
    // The inspector names the pane after what it is, the way the study's does;
    // the dock's own 'Details' is what every other product still reads.
    title: chrome.value.aux === 'inspector' ? 'Inspector' : 'Details',
    indicator: 'tab',
    focusRing: false,
  },
]

// The tint a focus band (or any other mode) published. `null` — the normal
// state — leaves the chrome exactly as it was.
const chromeTint = useChromeTint()

// Capture the hosted PaneGroup's exposed controller (see its
// `defineExpose({ controller })`) via a template ref, and register the shell's
// pane toggle/focus commands against it. The ref is null before mount / after
// unmount, so the commands stay inert until the group is live.
// usePaneCommands pushes into usePlatform().commands only — useKeybindings does
// the dispatch, so no second keydown listener is added.
const paneGroupRef = ref<InstanceType<typeof PaneGroup> | null>(null)
const controller = computed(() => paneGroupRef.value?.controller ?? null)
usePaneCommands(controller)

// ── A narrow window has no room for the side panes beside the page.
//
// Below `NARROW_WINDOW_WIDTH` the group is in drawer mode: every side pane is
// drawn folded and opens over the page. The mode is the group's own, so the
// panes' `collapsed` state and widths, which are what `usePanePersistence`
// saves, stay as the user left them, and a wide window shows them again.
//
// A navigation closes the drawer: what the user picked in it is now on the
// page. By path only, because a filter in a drawer may write to the query.
watch(
  () => route.path,
  () => closePaneDrawer(),
)

// ── The panel regions. Three, one per `PanelLocation`.
//
// The side regions are the `panel-left` / `panel-right` panes of the ROW group
// above and are driven through its `controller`. The bottom region is below.
//
// The bottom region is a COLUMN group nested in `main`.
//
// Its inner content pane is named `content`, not `main`, on purpose: the rules
// below that style `[data-pane='main']` (the stage surface, the inset stage)
// are about the outer stage and must not match it. The region holds its own
// controller; `usePanelRegion` drives it and persists its height. Modules fill
// it through `contributes.panels`, and a page can hide it with `hidePanels`.
const panelGroupRef = ref<InstanceType<typeof PaneGroup> | null>(null)
const panelController = computed(() => panelGroupRef.value?.controller ?? null)
const panelRegion = usePanelRegion(panelController, {
  hidden: () => chromeOverride.value.hidePanels,
})
// A page's `hidePanels` claim hides all three regions. `heldHidden` keeps a
// `hideScope`/`hideAux` claim that starts while a side region is maximized.
//
// A region nothing fills is hidden by CSS alone in a wide window. In a narrow
// one it would still open, as a drawer with nothing in it, so there it is
// hidden through the controller as well.
const narrow = useNarrowWindow()
const secondaryHidden = computed(
  () => narrow.value && (!hasSecondary.value || Boolean(chromeOverride.value.hideBrowse)),
)
const auxHidden = computed(
  () => Boolean(chromeOverride.value.hideAux) || (narrow.value && !hasAux.value),
)
const heldHidden = () => [
  ...(chromeOverride.value.hideScope ? ['scope'] : []),
  ...(secondaryHidden.value ? ['secondary'] : []),
  ...(auxHidden.value ? ['aux'] : []),
]
const leftPanelRegion = usePanelRegion(controller, {
  location: 'left',
  hidden: () => chromeOverride.value.hidePanels,
  heldHidden,
})
const rightPanelRegion = usePanelRegion(controller, {
  location: 'right',
  hidden: () => chromeOverride.value.hidePanels,
  heldHidden,
})
usePanelCommands()
// Detachable frames: `view.detach` / `view.dock`, the tab menu row, and the
// `viewDetachable` key those commands are gated on.
useViewCommands()
useViewDetachKey()
const { openFor: openContextMenu } = useContextMenu()
// Built once, like `panes`: the group builds its controller from this array.
const panelPanes = panelRegion.hydrate()
const sidePanes = Object.fromEntries(
  [...leftPanelRegion.hydrate(), ...rightPanelRegion.hydrate()].map((pane) => [pane.id, pane]),
)

// A page's `hideScope` claim. Through the controller's `hidden` state, not a
// CSS class: a CSS-hidden pane still counts in `enforceConstraints`, so the
// other panes would be clamped for width nobody sees. `hide`/`show` keep the
// pane's width and collapse state.
if (hasScope) {
  watch(
    [controller, () => chromeOverride.value.hideScope],
    ([ctl, hide]) => {
      if (!ctl) return
      if (hide) ctl.hide('scope')
      else ctl.show('scope')
    },
    { immediate: true },
  )
}

// A page's `hideAux` claim, the same way: the column and its width go. So does
// a region with nothing in it while the window is narrow. A region that fills up
// while a side panel is maximized waits for the restore.
const sideMaximized = computed(
  () => leftPanelRegion.maximized.value || rightPanelRegion.maximized.value,
)
for (const [id, hidden] of [
  ['secondary', secondaryHidden],
  ['aux', auxHidden],
] as const) {
  watch(
    [controller, hidden, sideMaximized],
    ([ctl, hide, maximized]) => {
      if (!ctl) return
      if (hide) ctl.hide(id)
      else if (!maximized) ctl.show(id)
    },
    { immediate: true },
  )
}

// ── The collapsed-panel USER layer.
//
// `@osdlc/panes-vue` resolves an indicator through five layers — per-pane user
// override → user setting → per-pane app config → group app config → package
// default. Settings ▸ Effects ▸ Collapsed panels is the "user setting" layer,
// so the object is created HERE and handed down, with its `default` kept in
// step with the appearance axis.
//
// `overrides` is left to the pane group to mutate: a per-panel right-click
// choice is the most specific layer and has to survive a change to this global
// one, which is the whole reason the state is a pair rather than a single id.
//
// `'auto'` maps to `null`, and the distinction is load-bearing. `null` means
// the user has chosen nothing, so the layout's own `indicator: 'tab'` on the
// side panes stands; choosing `spine` explicitly outranks it and the strip
// measures 13px instead of 21.
const appearance = useAppearance()
const indicatorPreference = createPaneIndicatorPreference()
watchEffect(() => {
  const choice = String(appearance.panels.value)
  indicatorPreference.default = choice === 'auto' ? null : choice
})

// ── Per-experience pane persistence.
// Key by experience id, derived from the route: experiences own the
// `/apps/<id>` prefix (ModuleManifest.id), so that id is the stable,
// human-legible persistence key; shell routes key by their top-level segment
// (`/settings` as `settings`, `/` as `home`). See `experienceKeyFromPath`.
const experienceId = computed(() => experienceKeyFromPath(route.path))
// Persistence lives entirely in the shell: the composable takes a
// swappable store (localStorage by default, ) and:
//   - hydrates the INITIAL `panes` for the current experience (reload restore,
//     ) — computed ONCE below since the group is built once;
//   - watches the controller and writes changes back (debounced), keyed by the
//     current experience;
//   - on an in-session experience switch (group persists, no remount), applies
//     the newly-active experience's saved snapshot to the live controller.
const panePersistence = usePanePersistence(controller, experienceId, undefined, {
  exclude: Object.values(PANEL_SIDE_PANES).map((pane) => pane.id),
})
// Built once (never reactive) so @osdlc/panes-vue's one-shot controller build sees
// the hydrated state for whatever experience is active at mount.
const panes = panePersistence.hydrate(basePanes).map((pane) => sidePanes[pane.id] ?? pane)

// ── Per-view secondary-pane title.
// The `secondary` pane's header/rail label should reflect the current view
// (e.g. 'Standards' / 'Milestones' / 'Tasks') a page registered via
// `<PaneContent region="secondary" title="…">`, falling back to the base
// 'Navigation' when none is set (so a host that registers no title is
// unchanged). We MUST NOT swap the `panes` array or its length/order (that would
// rebuild the controller and drop widths/collapse), so instead we make the
// single secondary config a reactive proxy IN PLACE and only mutate its `.title`.
// @osdlc/panes-vue's <Pane> reads `configs[id].title` through a computed, so a
// title change re-renders just that pane's label with no controller rebuild.
//
// A LONE section rides the same seam, one layer down: with one section holding
// the region there is no stack to read, so the pane header names it and the
// pane's own chevron folds it — which is why `<PaneSectionStack>` draws no
// heading of its own in that case. Several sections name themselves, so the
// pane keeps its base title. Precedence reads top to bottom: page title, then
// the lone section's, then the base.
const secondaryIndex = panes.findIndex((p) => p.id === 'secondary')
if (secondaryIndex !== -1) {
  const base = panes[secondaryIndex]!
  const baseTitle = base.title ?? 'Navigation'
  const reactiveSecondary = reactive(base)
  panes[secondaryIndex] = reactiveSecondary
  watchEffect(() => {
    const lone =
      !hasPageSecondary.value && secondarySections.value.length === 1
        ? secondarySections.value[0]!.title
        : undefined
    reactiveSecondary.title = paneRegistry.titles.secondary ?? lone ?? baseTitle
  })
}
</script>

<template>
  <!-- ── The surface window: one surface, the OS's own chrome, nothing else.
       No titlebar of ours (the OS draws it), no experience axis, no panes, no
       status bar, and no palette — a settings window offering "Go to Notes"
       would be offering a door that leads back to itself. -->
  <div v-if="isSurfaceWindow" class="surface-window" data-shell-surface-window>
    <slot />
  </div>

  <DsAppShell v-else>
    <!-- ── The titlebar command deck, in DsAppShell's window-spanning
         `titlebar` region rather than `navbar`: `navbar` starts to the RIGHT of
         the sidebar, and a titlebar that does not reach the window's left edge
         is not a titlebar. Hosts fill its regions through these pass-through
         slots; the frame's own defaults (context path, ghost search, ◫ layout
         control) render when a host passes nothing.

         The frame's layout mounts no `DsNavbar`: the path's app segment carries
         the product name. `DsNavbar` stays a `@osdlc/ui` component for any
         app that wants a page-level bar. -->
    <!-- A page that owns the window (`hideTitlebar`) draws its own top strip;
         under an overlay titlebar it keeps the traffic lights' corner clear
         and carries the drag region itself (`useWindowOverlayTitlebar`). -->
    <template v-if="!chromeOverride.hideTitlebar" #titlebar>
      <ShellTitlebar
        :overlay="overlayTitlebar"
        :merged="chrome.titlebar === 'merged'"
        :material="chrome.material"
      >
        <template v-if="$slots['titlebar-lights']" #lights>
          <slot name="titlebar-lights" />
        </template>
        <template v-if="$slots['titlebar-leading'] && !chromeOverride.hideTitlebarLeading" #leading>
          <slot name="titlebar-leading" />
        </template>
        <!-- A host wires search here, e.g. a `ShellSearchIndicator` with its
             own `@submit`. Unfilled, the titlebar keeps its default indicator,
             whose Enter opens the palette. -->
        <template v-if="$slots['titlebar-search']" #search>
          <slot name="titlebar-search" />
        </template>
        <!-- The experience strip takes the titlebar's flexible middle. A host that passes
             its own `#titlebar-center` wins: an explicit host slot always
             outranks a frame default — and under an overlay titlebar it
             inherits the strip's duty to carry `data-tauri-drag-region`,
             since whatever fills this run covers the spacer's own. -->
        <template v-if="$slots['titlebar-center'] || showTopStrip" #center>
          <slot name="titlebar-center">
            <ShellExperienceStrip :overlay="overlayTitlebar" />
          </slot>
        </template>
        <!-- `statusbar: 'quiet'` has nowhere else to put the bar's readouts, so
             they come up here — the study's `.fx-quiet`. `statusbar: 'off'`
             asks for neither the bar nor these, so it renders nothing. A host
             that passes its own `#titlebar-trailing` wins at any level, exactly
             as it does for `#center`: an explicit host slot outranks a frame
             default. -->
        <template v-if="$slots['titlebar-trailing'] || chrome.statusbar === 'quiet'" #trailing>
          <slot name="titlebar-trailing">
            <span class="quiet-status">
              <ShellModuleCount />
              <ShellStatusActions />
            </span>
          </slot>
        </template>
      </ShellTitlebar>
    </template>

    <template #sidebar>
      <!-- The rail placement of the experience strip: 46px where the sidebar
           was 256. Right-click either placement to move it (the menu rows are
           registered from `plugins/experience-strip.client.ts`). -->
      <ShellExperienceRail v-if="showRail" :material="chrome.material" />

      <DsSidebar v-else-if="showSidebar" v-model:collapsed="sidebarCollapsed">
        <template #header>
          <NuxtLink to="/" class="flex min-w-0 items-center gap-2 text-(--ds-text-primary)">
            <UIcon name="i-lucide-blocks" class="size-4 shrink-0" />
            <span class="truncate text-sm font-medium">{{ appConfig.product.name }}</span>
          </NuxtLink>
          <!-- Host injection point: a host can render extra sidebar-header
               chrome below the brand by passing a #sidebar-header slot to
               <NuxtLayout>. -->
          <slot name="sidebar-header" />
        </template>

        <nav class="flex flex-col gap-0.5">
          <NuxtLink
            v-for="item in nav"
            :key="item.to"
            :to="item.to"
            :class="[
              'flex items-center gap-2 rounded-(--ds-radius-sm) px-2 py-1.5 text-sm text-(--ds-text-secondary) pointer-coarse:min-h-11 hover:bg-(--ds-bg-hover)',
              isActive(item.to) ? 'bg-(--ds-bg-hover) text-(--ds-accent-text)' : '',
              focusRingCompact,
            ]"
          >
            <UIcon v-if="item.icon" :name="item.icon" class="size-4 shrink-0" />
            <span class="truncate">{{ item.label }}</span>
          </NuxtLink>
          <p v-if="nav.length === 0" class="px-2 py-1.5 text-xs text-(--ds-text-muted)">
            no experiences installed
          </p>
        </nav>

        <template #collapsed>
          <nav class="flex flex-col items-center gap-0.5">
            <NuxtLink
              v-for="item in nav"
              :key="item.to"
              :to="item.to"
              :class="[
                'flex size-8 items-center justify-center rounded-(--ds-radius-sm) text-(--ds-text-secondary) pointer-coarse:h-11 hover:bg-(--ds-bg-hover)',
                isActive(item.to) ? 'bg-(--ds-bg-hover) text-(--ds-accent-text)' : '',
                focusRingCompact,
              ]"
              :aria-label="item.label"
            >
              <UIcon v-if="item.icon" :name="item.icon" class="size-4" />
            </NuxtLink>
          </nav>
        </template>

        <template #footer>
          <!-- Shell-owned settings link — distinct from experience useNav()
               entries, so it lives here rather than in the nav loop above. -->
          <NuxtLink
            to="/settings"
            :class="[
              'touch-target flex items-center rounded-(--ds-radius-sm) text-sm text-(--ds-text-secondary) hover:bg-(--ds-bg-hover)',
              sidebarCollapsed ? 'size-8 justify-center' : 'gap-2 px-2 py-1.5',
              isActive('/settings') ? 'bg-(--ds-bg-hover) text-(--ds-accent-text)' : '',
              focusRingCompact,
            ]"
            aria-label="Settings"
          >
            <UIcon name="i-lucide-settings" class="size-4 shrink-0" />
            <span v-if="!sidebarCollapsed" class="truncate">Settings</span>
          </NuxtLink>
        </template>
      </DsSidebar>
    </template>

    <!-- The chrome stack: a host-owned band above the panes, and the tint the
         band publishes (see `useChromeTint`) painted down the shell's edge. -->
    <div
      class="chrome-stack"
      :data-chrome-tint="chromeTint ? '' : undefined"
      :style="chromeTintStyle(chromeTint)"
    >
      <slot name="chrome-band" />

      <!-- The two gates whose rules have to reach INTO the panes package's own
           elements ride data attributes here rather than props: `:deep()` from
           this file is the only way to style a `.pane` the layout does not
           render itself. Both are absent at their defaults, so a non-adopting
           host's DOM is unchanged. -->
      <div
        class="pane-host"
        :class="{
          'pane-host--empty-secondary': !hasSecondary || chromeOverride.hideBrowse,
          'pane-host--empty-aux': !hasAux,
        }"
        :data-shell-chrome-sidebar="sourceList ? 'source-list' : undefined"
        :data-shell-chrome-stage="chrome.stage === 'inset' ? 'inset' : undefined"
        :data-shell-chrome-material="chrome.material ? '' : undefined"
        :data-shell-chrome-aux-hidden="chromeOverride.hideAux ? '' : undefined"
        :data-shell-window-inactive="sourceList && !windowActive ? '' : undefined"
      >
        <PaneGroup
          ref="paneGroupRef"
          :panes="panes"
          :indicator-preference="indicatorPreference"
          :drawers="narrow"
        >
          <template v-if="hasScope" #scope>
            <slot name="scope" />
          </template>
          <template v-if="hasScopeRail" #scope-collapsed="slotProps">
            <slot name="scope-collapsed" v-bind="slotProps" />
          </template>
          <template #secondary>
            <!-- A page's single-filler claim shuts the browse column out. It
                 has to MOUNT rather than merely render, because a column that
                 registers a <PaneSection> draws nothing here and reaches the
                 stack below instead. -->
            <slot v-if="hasBrowse && !hasPageSecondary" name="browse" />
            <PaneOutlet v-if="hasPageSecondary" region="secondary" />
            <PaneSectionStack v-else-if="hasSections" region="secondary" />
          </template>
          <template #panel-left>
            <ShellPanelRegion
              location="left"
              :panels="leftPanelRegion.panels.value"
              :active-id="leftPanelRegion.activeId.value"
              :maximized="leftPanelRegion.maximized.value"
              @select="leftPanelRegion.select"
              @maximize="leftPanelRegion.toggleMaximize"
              @tabmenu="
                (id, event) => openContextMenu(PANEL_TAB_TARGET, id, event.clientX, event.clientY)
              "
              @collapse="leftPanelRegion.toggle"
            >
              <template #icon="{ panel }">
                <UIcon v-if="panel.icon" :name="panel.icon" class="size-3.5" />
              </template>
            </ShellPanelRegion>
          </template>
          <!-- ── The centre stage.
               `m6`'s `.main` is a column: sub-function tabs, then the stage.
               The wrapper exists ONLY for a host that adopted the experience
               axis; without it the default slot sits directly in the
               panel region's `content` pane, whose `.pane__content` is then
               the scroll container. -->
          <template #main>
            <!-- The bottom panel region: a column group around the stage. It is
                 always mounted, because the stage must not remount when a
                 module contributes a panel; with no panel the `panel` pane is
                 hidden and `content` fills the group. -->
            <PaneGroup ref="panelGroupRef" axis="column" :panes="panelPanes">
              <template #content>
                <div v-if="stripEnabled" class="stage-stack">
                  <!-- One stage, or several once tabs have been dragged out to
                       split it — `StageSplit.vue` owns that layout, the
                       document-tab rows and the sub-function strip below them.
                       `kind` and `arity` are
                       published for EVERY view under the strip, banner or no
                       banner: a banner renders only over a `scoped` surface that
                       cannot cover the scope, so the two facts a fleet sweep has
                       to judge are exactly the two a bannerless view would
                       otherwise never state. -->
                  <StageSplit
                    :tiled="tiled"
                    :kind="stageCapability.kind"
                    :arity="stageCapability.arity"
                  >
                    <slot />
                  </StageSplit>
                </div>
                <slot v-else />
              </template>
              <template #panel>
                <ShellPanelRegion
                  :panels="panelRegion.panels.value"
                  :active-id="panelRegion.activeId.value"
                  :maximized="panelRegion.maximized.value"
                  @select="panelRegion.select"
                  @maximize="panelRegion.toggleMaximize"
                  @tabmenu="
                    (id, event) =>
                      openContextMenu(PANEL_TAB_TARGET, id, event.clientX, event.clientY)
                  "
                  @collapse="panelRegion.toggle"
                >
                  <template #icon="{ panel }">
                    <UIcon v-if="panel.icon" :name="panel.icon" class="size-3.5" />
                  </template>
                </ShellPanelRegion>
              </template>
            </PaneGroup>
          </template>
          <template #panel-right>
            <ShellPanelRegion
              location="right"
              :panels="rightPanelRegion.panels.value"
              :active-id="rightPanelRegion.activeId.value"
              :maximized="rightPanelRegion.maximized.value"
              @select="rightPanelRegion.select"
              @maximize="rightPanelRegion.toggleMaximize"
              @tabmenu="
                (id, event) => openContextMenu(PANEL_TAB_TARGET, id, event.clientX, event.clientY)
              "
              @collapse="rightPanelRegion.toggle"
            >
              <template #icon="{ panel }">
                <UIcon v-if="panel.icon" :name="panel.icon" class="size-3.5" />
              </template>
            </ShellPanelRegion>
          </template>
          <template #aux>
            <PaneOutlet v-if="hasPageAux" region="aux" />
            <ShellContextDock v-else :inspector="chrome.aux === 'inspector'" />
          </template>
        </PaneGroup>
      </div>
    </div>

    <!-- Only `appConfig.shell.chrome.statusbar: 'full'` mounts the bar. Under
         `quiet` its two readouts render in the titlebar's trailing region
         above, and under `off` nowhere. Either way the bar is not hidden, it is
         never mounted — the same "absent, not hidden" rule the surface window
         applies one level up. A page's `hideStatusbar` claim unmounts it too. -->
    <template v-if="chrome.statusbar === 'full' && !chromeOverride.hideStatusbar" #statusbar>
      <DsStatusBar>
        <template #start>
          <ShellModuleCount />
        </template>
        <template #end>
          <ShellStatusActions />
          <!-- `top` strip placement only: `rail` already isolates Settings in
               its own footer (ShellExperienceRail.vue), and a host with no
               strip at all carries it in the sidebar footer. Isolating it
               here too would duplicate it in both cases. -->
          <template v-if="showTopStrip">
            <span class="h-3.5 w-px bg-(--ds-border)" aria-hidden="true" />
            <NuxtLink
              to="/settings"
              :class="[
                'touch-target flex items-center rounded-(--ds-radius-xs) p-1 hover:bg-(--ds-bg-hover)',
                isActive('/settings') ? 'shell-statusbar-settings--on' : '',
                focusRingCompact,
              ]"
              aria-label="Settings"
              data-shell-statusbar-settings
            >
              <UIcon name="i-lucide-settings" class="size-3.5" />
            </NuxtLink>
          </template>
        </template>
      </DsStatusBar>
    </template>
  </DsAppShell>
  <ShellPalette v-if="!isSurfaceWindow" v-model:open="paletteOpen" />
  <!-- The other half of the ⌘K surface: the capture bar the arbiter
       opens where the route's module contributes `shell:capture`. Mounted
       beside the palette and gated the same way — one key, one surface, and
       neither half belongs in a window that IS one detached form. -->
  <ShellCapture v-if="!isSurfaceWindow" />
  <ShellContextMenuHost />
  <!-- The BROWSER container for a detached surface — the frame's third global
       overlay host, beside the palette and the context menu, and driven by the
       same registry the middleware reads. Never mounted in a surface window:
       there the route IS the window. -->
  <ShellSurfaceModal v-if="!isSurfaceWindow" />
  <!-- ⌘/ lists the chords; mounted in every window, since a surface window
       has commands too. -->
  <ShellShortcuts />
</template>

<style scoped>
/* A real class, not a `text-(--ds-accent-text)` Tailwind utility: `shell.css`
   deliberately declares `a { color: inherit }` unlayered, so it beats any
   Tailwind utility class (cascade layers always lose to unlayered rules,
   regardless of specificity). A plain scoped class is unlayered too, so
   normal specificity applies and this wins — the same reason
   ShellExperienceStrip.vue's `.shell-strip__tab--on` is a hand-written rule
   rather than a utility class. */
.shell-statusbar-settings--on {
  color: var(--ds-accent-text);
}

/* The surface window's whole layout. The OS draws the frame; this draws the
   ground the surface sits on and gets out of the way. */
.surface-window {
  display: flex;
  flex-direction: column;
  height: 100dvh;
  padding: env(safe-area-inset-top, 0px) env(safe-area-inset-right, 0px)
    env(safe-area-inset-bottom, 0px) env(safe-area-inset-left, 0px);
  min-height: 0;
  background: var(--ds-bg-base);
  color: var(--ds-text-primary);
}

/* The chrome stack fills DsAppShell's main region and stacks the (optional)
   band above the pane host. With no band the slot renders nothing and this is
   a single-child column — the pane host still gets the whole height. */
.chrome-stack {
  position: relative;
  display: flex;
  flex-direction: column;
  height: 100%;
  width: 100%;
  min-height: 0;
}

/* THE TINT. A pseudo-element rather than a border or an inset shadow on the
   stack: a border would move the layout by 3px every time focus is entered,
   and an inset shadow paints UNDER the panes' own backgrounds, which cover it.
   An overlay is the only one of the three that costs no layout and stays
   visible; `pointer-events: none` keeps it out of every interaction. */
.chrome-stack[data-chrome-tint]::after {
  content: '';
  position: absolute;
  inset: 0;
  z-index: 90;
  pointer-events: none;
  /* `.win.focused .body{box-shadow:inset 3px 0 0 var(--vh)}` — the mock's own
     edge, plus a hairline of the same hue around the rest of the frame so the
     mode is legible on a wide screen where the left edge is far away. */
  box-shadow:
    inset 3px 0 0 var(--ds-vault-color),
    inset 0 0 0 1px
      color-mix(in srgb, var(--ds-vault-color) var(--ds-vault-edge-strength), transparent);
}

/* The centre stage's own box — the mock's `.main`. What is inside it is
   `StageSplit.vue`'s: one stage of tab row, sub-function strip and body, or
   several of them tiled by the layout tree. `height:100%` resolves because
   `.pane__content` is a flex item with a definite height. */
.stage-stack {
  display: flex;
  flex-direction: column;
  height: 100%;
  min-height: 0;
}

/* The pane host fills the rest of the stack. The routed page renders in the
   flex `main` pane; the resizable `scope`/`secondary`/`aux` rails sit
   alongside it. */
.pane-host {
  flex: 1 1 auto;
  min-height: 0;
  width: 100%;
  /* The panes package numbers its own overlays on the host's scale (collapsed
     pane 70, peek 80, focus ring 90) so a collapsed rail wins hover against an
     edge-resize strip. The frame has no such strip, and left in the root
     context those numbers also beat the titlebar's dropdowns (a host's
     switcher at 50). Isolating here keeps the pane order intact inside the
     host and paints the whole host BELOW every titlebar popover. */
  isolation: isolate;
  /* bridge @osdlc/panes-vue's `--pane-*` theming contract onto the host's
     `--ds-*` semantic tokens, so pane chrome (surface, borders, header/rail text,
     focus ring, divider) inherits the palette AND rides dark mode automatically
     — the `--ds-*` tokens already resolve light/dark, so the panes follow. */
  --pane-bg: var(--ds-bg-base);
  --pane-fg: var(--ds-text-primary);
  --pane-surface: var(--ds-bg-surface);
  --pane-border: var(--ds-border);
  --pane-header-fg: var(--ds-text-secondary);
  --pane-rail-fg: var(--ds-text-secondary);
  --pane-accent: var(--ds-accent);
  /* Subdued, not the full-strength `--ds-focus-ring-color` every native
     `:focus-visible` outline uses — falls back to it for a host DS layer
     that predates the dedicated token. */
  --pane-focus-ring: var(--ds-pane-focus-ring-color, var(--ds-focus-ring-color));
  /* PaneIndicator's :focus-visible outline is a real focus-visible affordance,
     not the subdued focused-pane overlay above — keep it at full accent
     strength. */
  --pane-indicator-focus-ring: var(--ds-focus-ring-color);
  --pane-divider-hover: var(--ds-accent);

  /* Collapsed-indicator chrome — the strip a folded pane leaves behind. It is
     rail furniture, not surface, so it reads off the rail tier. */
  --pane-indicator-bg: var(--ds-bg-rail);
  --pane-indicator-bg-hover: var(--ds-bg-hover);
  --pane-indicator-fg: var(--ds-text-muted);
  --pane-indicator-fg-hover: var(--ds-text-primary);
  --pane-indicator-label-fg: var(--ds-text-label);
  --pane-indicator-grip: var(--ds-border);
  --pane-peek-shadow: var(--ds-shadow-popover);
  --pane-peek-shadow-end: var(--ds-shadow-popover);
  --pane-menu-bg: var(--ds-bg-surface);
  --pane-menu-fg: var(--ds-text-primary);
  --pane-menu-hover-bg: var(--ds-bg-hover);
  --pane-menu-shadow: var(--ds-shadow-popover);

  /* Motion: the panes package declares its own `--pane-motion-*` vocabulary
     with the design values as defaults, so it renders standalone; here the
     appearance engine takes ownership, and re-pointing `--ds-motion-panel`
     (density/theme/settings) re-times the pane slide with it. */
  --pane-motion-panel: var(--ds-motion-panel);
  --pane-motion-fast: var(--ds-motion-fast);
  --pane-motion-label: var(--ds-motion-label);
  --pane-motion-fade: var(--ds-motion-fade);
  --pane-motion-fade-out: var(--ds-motion-fade-out);

  /* ── The scope-rail seam's SNAPSHOT, taken here on purpose.
     The scope pane below re-points its subtree's `--ds-text-*` / `--ds-border`
     / `--ds-bg-hover` onto the `--ds-scope-*` vocabulary (the `data-rail`
     axis's surface). Two things still need the WINDOW's own values inside
     that subtree: scope cards (which keep the window's card ink under a dark
     chassis — the white-cards-on-dark-rail idiom) and any host whose token
     layer predates the vocabulary (the fallbacks). A capture INSIDE the
     subtree would read the re-pointed values — custom properties resolve
     against the element's own final set — so the snapshot lives on this
     element, the last one where the window's seeds are still in effect. */
  --frame-scope-seed-rail-bg: var(--ds-bg-rail);
  --frame-scope-seed-ink: var(--ds-text-primary);
  --frame-scope-seed-ink-secondary: var(--ds-text-secondary);
  --frame-scope-seed-ink-muted: var(--ds-text-muted);
  --frame-scope-seed-ink-label: var(--ds-text-label);
  --frame-scope-seed-ink-dim: var(--ds-text-dim);
  --frame-scope-seed-border: var(--ds-border);
  --frame-scope-seed-hover: var(--ds-bg-hover);
}

/* Bridges `data-pane-radius='round'` to `--ds-radius-surface` — see
   `DsPaneRadius` in packages/ts/ui/app/composables/useAppearance.ts for why
   pane-corner rounding is its own axis, kept off `data-radius`. */
[data-pane-radius='round'] .pane-host {
  --pane-radius: var(--ds-radius-surface);
}

/* ── The scope pane renders the scope-rail vocabulary (`data-rail` axis).
   Two seams meet here, and both must be crossed ON the pane element:

   1. The pane contract (`--pane-surface` / `--pane-border` /
      `--pane-header-fg` and the indicator set) resolves on `.pane-host`
      above, OUTSIDE this subtree — a token override scoped to the pane
      never reaches those substitutions, so the contract is re-declared
      here against the scope vocabulary.
   2. Pane CONTENT reads window tokens (`--ds-bg-rail` grounds
      ScopeItemPane/ScopeItemRail, `--ds-text-*` inks every label), so those
      are re-pointed onto the scope set within the subtree — which is what
      keeps `--ds-bg-rail` itself untouched for the browse tree and the
      collapsed indicators of the OTHER panes.

   At the default rail (`flat`, attribute absent) every `--ds-scope-*` token
   aliases exactly what these declarations consumed before, so this block is
   a no-op by construction — verified by pixel-comparing home captures from
   builds without and with it (byte-identical in both color modes). The
   `--frame-scope-seed-*` fallbacks carry hosts that supply the 25 contract
   tokens without the scope vocabulary. */
.pane-host :deep([data-pane='scope']) {
  --pane-surface: var(--ds-scope-bg, var(--frame-scope-seed-rail-bg));
  --pane-border: var(--ds-scope-border, var(--frame-scope-seed-border));
  --pane-header-fg: var(--ds-scope-ink-secondary, var(--frame-scope-seed-ink-secondary));
  --pane-indicator-bg: var(--ds-scope-bg, var(--frame-scope-seed-rail-bg));
  --pane-indicator-bg-hover: var(--ds-scope-hover, var(--frame-scope-seed-hover));
  --pane-indicator-fg: var(--ds-scope-ink-muted, var(--frame-scope-seed-ink-muted));
  --pane-indicator-fg-hover: var(--ds-scope-ink, var(--frame-scope-seed-ink));
  --pane-indicator-label-fg: var(--ds-scope-ink-label, var(--frame-scope-seed-ink-label));
  --pane-indicator-grip: var(--ds-scope-border, var(--frame-scope-seed-border));

  --ds-bg-rail: var(--ds-scope-bg, var(--frame-scope-seed-rail-bg));
  --ds-text-primary: var(--ds-scope-ink, var(--frame-scope-seed-ink));
  --ds-text-secondary: var(--ds-scope-ink-secondary, var(--frame-scope-seed-ink-secondary));
  --ds-text-muted: var(--ds-scope-ink-muted, var(--frame-scope-seed-ink-muted));
  --ds-text-label: var(--ds-scope-ink-label, var(--frame-scope-seed-ink-label));
  --ds-text-dim: var(--ds-scope-ink-dim, var(--frame-scope-seed-ink-dim));
  --ds-border: var(--ds-scope-border, var(--frame-scope-seed-border));
  --ds-bg-hover: var(--ds-scope-hover, var(--frame-scope-seed-hover));
}

/* Scope cards stay the WINDOW's cards whatever the rail wears: their ground
   is `--ds-bg-elevated` (never re-pointed), so their ink/border/hover must be
   the window's too, or a dark chassis would put light rail ink on a light
   card. The snapshot above is that window set, un-re-pointed. At the default
   rail this restores values that never moved — a no-op. */
.pane-host :deep([data-pane='scope'] [data-scope-card]) {
  --ds-text-primary: var(--frame-scope-seed-ink);
  --ds-text-secondary: var(--frame-scope-seed-ink-secondary);
  --ds-text-muted: var(--frame-scope-seed-ink-muted);
  --ds-text-label: var(--frame-scope-seed-ink-label);
  --ds-text-dim: var(--frame-scope-seed-ink-dim);
  --ds-border: var(--frame-scope-seed-border);
  --ds-bg-hover: var(--frame-scope-seed-hover);
}

/* ── The main pane renders the STAGE SEAM (`--ds-main-bg`) — the scope-rail
   seam's sibling for the center work area. The pane contract resolves
   `--pane-surface` on `.pane-host` above (the same reason the scope pane
   re-declares it), so the main pane re-declares it here against the seam
   token. Its Tier-2 default aliases exactly `--ds-bg-surface` — the value
   this pane always painted — so with no theme re-pointing the seam this
   block is a no-op by construction, verified by pixel-comparing home
   captures from builds without and with it (byte-identical in both color
   modes). A sunken-stage theme (the machined family, in dark) re-points
   the token at its own `--ds-bg-stage`, and the work area drops below the
   chrome while cards, popovers and the side panes keep their own tokens.
   The `--ds-bg-surface` fallback carries hosts whose token layer predates
   the seam — nothing re-points `--ds-bg-surface` inside this subtree, so no
   snapshot is needed. */
.pane-host :deep([data-pane='main']) {
  --pane-surface: var(--ds-main-bg, var(--ds-bg-surface));
}

/* ── The quiet window's readouts, in the titlebar's trailing region.
   The study's `.fx-quiet`: one muted inline cluster, not a second status bar. */
.quiet-status {
  display: inline-flex;
  flex: 0 0 auto;
  align-items: center;
  gap: 6px;
  color: var(--ds-text-muted);
  font-size: 11.5px;
}

/* ── The source-list sidebar (`appConfig.shell.chrome.sidebar`).
   : 220–260px, 24px rows, accent-tinted selection at about 14% that
   desaturates when the window is not frontmost. The width is the pane config
   above; this is the treatment.

   WHAT A ROW IS. The gate changes treatment, not content — the rows are
   whatever the experience registered for the `secondary` region. So the
   contract is the semantic shape a source list already has: links or buttons
   inside a `<nav>`, with the open one carrying `aria-current` (what `NuxtLink`
   stamps) or `aria-selected`. An experience that renders its navigation any
   other way keeps its own look, which is the safe failure. */
.pane-host[data-shell-chrome-sidebar='source-list'] :deep([data-pane='secondary']) {
  --pane-surface: var(--ds-bg-panel);
}

.pane-host[data-shell-chrome-sidebar='source-list'] :deep([data-pane='secondary'] .pane__content) {
  padding: 8px;
}

.pane-host[data-shell-chrome-sidebar='source-list'] :deep([data-pane='secondary'] nav a),
.pane-host[data-shell-chrome-sidebar='source-list'] :deep([data-pane='secondary'] nav button) {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 24px;
  padding-inline: 8px;
  border-radius: var(--ds-radius-sm);
  color: var(--ds-text-secondary);
}

.pane-host[data-shell-chrome-sidebar='source-list']
  :deep([data-pane='secondary'] nav a[aria-current]),
.pane-host[data-shell-chrome-sidebar='source-list']
  :deep([data-pane='secondary'] nav [aria-selected='true']) {
  background: color-mix(in srgb, var(--ds-accent) 14%, transparent);
  color: var(--ds-accent-text);
  font-weight: 500;
}

/* Frontmost is what the accent means. A background window's source list keeps
   the selection legible and drops the colour, which is the macOS rule and the
   reason `useWindowActive` exists at all. */
.pane-host[data-shell-chrome-sidebar='source-list'][data-shell-window-inactive]
  :deep([data-pane='secondary'] nav a[aria-current]),
.pane-host[data-shell-chrome-sidebar='source-list'][data-shell-window-inactive]
  :deep([data-pane='secondary'] nav [aria-selected='true']) {
  background: color-mix(in srgb, var(--ds-text-primary) 10%, transparent);
  color: var(--ds-text-primary);
}

/* Materials on the source list — the sidebar's own §2b token, and the one blur
   radius the materials share. */
.pane-host[data-shell-chrome-sidebar='source-list'][data-shell-chrome-material]
  :deep([data-pane='secondary']) {
  --pane-surface: var(--ds-material-sidebar);
  backdrop-filter: blur(var(--ds-material-blur));
}

/* ── The inset stage (`appConfig.shell.chrome.stage`).
   The centre pane floats on the window ground with an 8px gutter instead of
   meeting the chrome flush. A margin rather than padding on the host: only the
   stage floats, and the side panes keep docking against the window edge the way
   a macOS sidebar and inspector do. */
.pane-host[data-shell-chrome-stage='inset'] :deep([data-pane='main']) {
  margin: 8px;
  border-right-color: transparent;
  border-radius: var(--ds-radius-surface);
  box-shadow: var(--ds-shadow-card);
}

/* hide a side rail (and the divider adjoining it) when nothing fills
   that region, so single-column experiences render as one column with no
   empty rails. This hides only the empty pane's DOM — the group and its
   `main` pane (holding the routed page) never remount, so pane state persists
   and no register/unregister feedback loop is created.
   Pane roots carry `data-pane="<id>"`; a divider renders immediately after
   `secondary` and immediately before `aux`. */
.pane-host--empty-secondary :deep([data-pane='secondary']),
.pane-host--empty-secondary :deep([data-pane='secondary'] + .pane-divider) {
  display: none;
}
.pane-host--empty-aux :deep([data-pane='aux']),
.pane-host--empty-aux :deep(.pane-divider:has(+ [data-pane='aux'])) {
  display: none;
}
/* A page that claims `hideAux` owns the window's right edge: no pane border there. */
.pane-host[data-shell-chrome-aux-hidden] :deep([data-pane='main']) {
  border-right-width: 0;
}
</style>
