<script setup lang="ts">
// The panes specimen is the one section that drives a real package component
// rather than a token: `@osdlc/panes-vue` is a plain Vue 3 package, so it is
// imported explicitly (there is no Nuxt auto-import for it) exactly as
// `layouts/default.vue` does.
import {
  BUILT_IN_PANE_INDICATORS,
  PaneGroup,
  type PaneConfig,
  type PaneIndicatorDefinition,
} from '@osdlc/panes-vue'
import { useScopeSelection, type ScopeItem } from '../composables/useScopeSelection'
import { useActivePaneController } from '../composables/usePaneCommands'
import type { PathSegment, PathVariant } from '../composables/useContextPath'

// `/lab` — the design-system specimen page. It renders the `--ds-*` token
// contract and the `D*` component set from the PUBLIC package API only — no
// imports from any solution, no hardcoded colours. That constraint IS the
// point: if this page renders, a foreign host (another host shell) that
// supplies the same token layer gets the same design system for free.
//
// Deliberately UNLISTED, not dev-gated: it ships in production builds (so
// Playwright can drive the built SPA) but is registered in no nav entry and no
// command-palette command, so it is reachable only by typing the URL.
//
// Every specimen carries stable query hooks:
//   - `data-lab="<section>"`      on each section wrapper
//   - `data-lab-token="<name>"`   on each individual swatch / box / bar
//   - `data-lab-value`            on the live `getComputedStyle` readout
//   - `data-lab-component="<D*>"` on each component specimen
//   - `data-lab-cell="<theme>-<density>"` on each appearance-matrix cell,
//     plus `data-lab-cell-theme` / `data-lab-cell-density`
//   - `data-lab-appearance="<axis>"` on each live appearance control
//   - `data-lab-pane="<id>"` on each pane's resolved-style readout, carrying
//     `data-lab-pane-indicator="<style>"`; `data-lab-pane-control="…"` on each
//     pane control; `data-lab-pane-body="<id>"` on the content inside a pane
// These are the page's contract with the Playwright specs under
//  — keep them stable.

const { isDark, resolvedTheme, toggleTheme } = useDsTheme()

// ── The appearance engine.
// Two surfaces on this page, deliberately different in kind:
//   1. The LIVE CONTROLS below drive `useAppearance()`, i.e. the real state
//      stamped onto `<html>`. A lab affordance for a human, not the Settings
//      surface, which owns the same store.
//   2. The MATRIX renders every theme × density combination at once, as
//      wrappers rather than as root state. Both are possible because no
//      appearance block in tokens.css is written against `:root`.
const appearance = useAppearance()

// Types taken from the composable rather than by importing the axis enums —
// this page names no type from any package, which is the same constraint every
// other specimen on it obeys.
type AppearancePatch = Parameters<typeof appearance.set>[0]
type AppearanceAxis = keyof AppearancePatch
type StampedAttribute = keyof typeof appearance.attributes.value

/**
 * Push one axis from a `<select>` into the real state. `set()` runs every
 * value through the composable's own normaliser, so an out-of-enum string
 * falls back to the current one instead of corrupting state — the narrowing
 * casts below are safe by construction.
 */
function setAxis(axis: AppearanceAxis, select: HTMLSelectElement) {
  const value = select.value
  switch (axis) {
    case 'theme':
      appearance.set({ theme: value })
      break
    case 'flatColor':
      appearance.set({ flatColor: value as AppearancePatch['flatColor'] })
      break
    case 'density':
      appearance.set({ density: value as AppearancePatch['density'] })
      break
    case 'radius':
      appearance.set({ radius: value as AppearancePatch['radius'] })
      break
    case 'shadow':
      appearance.set({ shadow: value as AppearancePatch['shadow'] })
      break
    case 'rail':
      appearance.set({ rail: value as AppearancePatch['rail'] })
      break
    case 'contrast':
      appearance.set({ contrast: value as AppearancePatch['contrast'] })
      break
    case 'path':
      appearance.set({ path: value as AppearancePatch['path'] })
      break
    case 'icons':
      // The GUARDED setter, not `set()`. `set()` is the bulk/hydration path and
      // stays permissive so a persisted id whose registrant has not loaded yet
      // survives; a user-facing control must go through the refusal, or the lab
      // could stamp a rendering the Settings pane will not.
      //
      // A refusal changes no state, so nothing re-renders the one-way-bound
      // select: put it back by hand, or it keeps showing the refused option.
      if (!appearance.setIcons(value)) select.value = String(appearance.icons.value)
      break
    case 'panels':
      appearance.set({ panels: value })
      break
  }
}

interface AxisOption {
  value: string
  label: string
}

interface AxisControl {
  /** `data-lab-appearance` hook AND the key in the appearance patch. */
  id: AppearanceAxis
  label: string
  options: () => AxisOption[]
  current: () => string
  /** The value at which `useAppearance()` REMOVES the attribute. */
  defaultValue: string | null
  attribute: StampedAttribute
}

const densityOptions: AxisOption[] = [
  { value: 'comfy', label: 'Comfy' },
  { value: 'cozy', label: 'Cozy' },
  { value: 'compact', label: 'Compact' },
  { value: 'trim', label: 'Trim' },
]
const radiusOptions: AxisOption[] = [
  { value: 'sharp', label: 'Sharp' },
  { value: 'soft', label: 'Soft' },
  { value: 'round', label: 'Round' },
  { value: 'crisp', label: 'Crisp' },
]
const shadowOptions: AxisOption[] = [
  { value: 'flat', label: 'Flat' },
  { value: 'soft', label: 'Soft' },
  { value: 'deep', label: 'Deep' },
]
const flatOptions: AxisOption[] = [
  { value: 'hi', label: 'Hi colour' },
  { value: 'lo', label: 'Lo colour' },
]
// The rail axis re-points the Tier-2 scope-rail group, and its consumer is
// the scope pane's subtree — so like `path` its effect is invisible on this
// page's swatches; what this row proves is the attribute contract.
const railOptions: AxisOption[] = [
  { value: 'flat', label: 'Flat' },
  { value: 'washed', label: 'Washed' },
  { value: 'chassis', label: 'Chassis' },
]

// The contrast axis is the odd one out: it re-points TIER-1 text seeds rather
// than geometry or elevation. Standard IS the mock, and the mock is not AA.
const contrastOptions: AxisOption[] = [
  { value: 'aa', label: 'AA' },
  { value: 'standard', label: 'Standard (mock)' },
]

// The path axis's consumer is a component rather than a token block, so its
// effect is invisible on this page's swatches — watch the shell's own titlebar
// path instead (the titlebar section's rows pass their variant explicitly).
const pathOptions: AxisOption[] = [
  { value: 'crumb', label: 'Breadcrumb' },
  { value: 'chips', label: 'Chips' },
  { value: 'fused', label: 'Fused' },
]

// Two more axes, both component-consumed like `path`.
//
// `panels` is the USER layer of the pane-indicator chain, so its values are
// the registered styles plus `auto` (= no user choice): the package's built-in
// set, then any style the shell's live pane controller adds (the registry the
// Settings row lists), so whatever the user picked there has an option here.
// This page is about the ATTRIBUTE contract — that the axis stamps and
// un-stamps correctly — and the resolution itself is measured in
// shell-panes.e2e.ts, against a real pane group, at the pixel. This page's own
// `ribbon` lives only in the lab group that registers it, so it is not listed.
const activePaneController = useActivePaneController()
const panelOptions = computed<AxisOption[]>(() => {
  const styles = [
    ...BUILT_IN_PANE_INDICATORS,
    ...(activePaneController.value?.indicators.list() ?? []),
  ].filter((style) => !style.hidden)
  // Keyed by id: a built-in the controller also lists appears once.
  const byId = new Map(styles.map((style) => [style.id, style.label]))
  return [
    { value: 'auto', label: 'Automatic' },
    ...[...byId].map(([value, label]) => ({ value, label })),
  ]
})

const axisControls: AxisControl[] = [
  {
    id: 'theme',
    label: 'Theme',
    // From the REGISTRY, not a literal list — an app-registered theme shows up
    // here for free (extension contract §2b.1).
    options: () => appearance.themes.value.map((t) => ({ value: String(t.id), label: t.label })),
    current: () => String(appearance.theme.value),
    defaultValue: 'platinum-ii',
    attribute: 'data-theme',
  },
  {
    id: 'flatColor',
    label: 'Flat colour',
    options: () => flatOptions,
    current: () => appearance.flatColor.value,
    // `data-flat` is the one axis whose default is NOT absence — it is present
    // with a value while Flat is active and absent under every other theme.
    defaultValue: null,
    attribute: 'data-flat',
  },
  {
    id: 'density',
    label: 'Density',
    options: () => densityOptions,
    current: () => appearance.density.value,
    defaultValue: 'cozy',
    attribute: 'data-density',
  },
  {
    id: 'radius',
    label: 'Radius',
    options: () => radiusOptions,
    current: () => appearance.radius.value,
    defaultValue: 'soft',
    attribute: 'data-radius',
  },
  {
    id: 'shadow',
    label: 'Shadow',
    options: () => shadowOptions,
    current: () => appearance.shadow.value,
    defaultValue: 'soft',
    attribute: 'data-shadow',
  },
  {
    id: 'rail',
    label: 'Rail',
    options: () => railOptions,
    current: () => appearance.rail.value,
    defaultValue: 'flat',
    attribute: 'data-rail',
  },
  {
    id: 'contrast',
    label: 'Contrast',
    options: () => contrastOptions,
    current: () => appearance.contrast.value,
    defaultValue: 'aa',
    attribute: 'data-contrast',
  },
  {
    id: 'path',
    label: 'Title bar path',
    options: () => pathOptions,
    current: () => appearance.path.value,
    defaultValue: 'crumb',
    attribute: 'data-path',
  },
  {
    id: 'icons',
    label: 'Icon rendering',
    // From the REGISTRY, like the theme row. The built-in Solid and Duotone
    // entries are `available: false` (they need a custom Iconify transform), so
    // they are offered and refused, which is what `setIcons()` enforces.
    options: () =>
      appearance.iconRenderings.value.map((r) => ({
        value: String(r.id),
        label: r.available ? r.label : `${r.label} (unavailable)`,
      })),
    current: () => String(appearance.icons.value),
    defaultValue: 'outline',
    attribute: 'data-icons',
  },
  {
    id: 'panels',
    label: 'Collapsed panels',
    options: () => panelOptions.value,
    current: () => String(appearance.panels.value),
    defaultValue: 'auto',
    attribute: 'data-panels',
  },
]

/** What `useAppearance()` currently has stamped on `<html>`; `null` = absent. */
const stampedAttributes = computed(() => appearance.attributes.value)

// ── The theme × density matrix.
// Every registered theme × every density on one page;
// the light/dark axis is the screenshot taken twice rather than a fourth
// dimension of cells.
//
// A cell is a plain wrapper carrying the same attributes `useAppearance()`
// stamps on `<html>` — that is the whole point of the axis blocks in
// tokens.css keying on the bare attribute instead of `:root[…]`. `.dark` goes
// on the SAME element, because the dark theme blocks are `.dark[data-theme=…]`
// and need both on one element to match.
//
// Platinum II and Cozy are the un-attributed base, so tokens.css carries an
// explicit `[data-theme='platinum-ii']` / `[data-density='cozy']` block for
// each. A cell cannot opt into an ABSENT attribute, so without those blocks
// the default cells would follow the document root instead of their own pair.
// Neither block can match at the root, where neither attribute is ever
// stamped, so they change nothing there and make a SUBTREE exact.
const matrixDensities = densityOptions

const matrixCells = computed(() =>
  appearance.themes.value.flatMap((theme) =>
    matrixDensities.map((density) => ({
      id: `${String(theme.id)}-${density.value}`,
      theme: String(theme.id),
      themeLabel: theme.label,
      density: density.value,
      densityLabel: density.label,
      // Both are stamped outright, including the defaults: the two opt-in
      // blocks exist for exactly this, and a cell that removed its attribute
      // would go back to inheriting the root.
      themeAttr: String(theme.id),
      densityAttr: density.value,
    })),
  ),
)

// Surface tiers a cell shows as swatches. The hover pair is deliberately out:
// Mono's whole claim is that every NON-hover surface is one colour, and the
// two hover washes are its documented exception.
const cellSurfaces = [
  '--ds-bg-base',
  '--ds-bg-surface',
  '--ds-bg-elevated',
  '--ds-bg-panel',
  '--ds-bg-chip',
]
const cellTextTiers = [
  '--ds-text-primary',
  '--ds-text-secondary',
  '--ds-text-muted',
  '--ds-text-dim',
]
// Three hues, so "Mono keeps the vault colour" and "Flat-lo desaturates it"
// are both visible rather than asserted.
const cellVaultHues = ['254.1', '150.5', '76.9']

/**
 * `--ds-vault-color` is a `var()` alias declared on the bare `:root` block, so
 * it substitutes at `<html>` and does not re-resolve inside a themed subtree.
 * Per-vault code re-states the `oklch()` locally for exactly this reason (the
 * vault-hue section below does the same); the cell's own `--ds-vault-chroma` is
 * then the one that applies, which is what makes Flat-lo read desaturated.
 */
function vaultDotStyle(hue: string) {
  return {
    '--ds-vault-hue': hue,
    '--ds-vault-color':
      'oklch(var(--ds-vault-lightness) var(--ds-vault-chroma) var(--ds-vault-hue))',
    background: 'var(--ds-vault-color)',
  }
}

type SwatchKind = 'bg' | 'text' | 'border' | 'fill'

interface TokenGroup {
  id: string
  title: string
  kind: SwatchKind
  tokens: string[]
}

// The colour half of the token contract, grouped by role. Names come straight
// from the contract — including the ones the token layer may not have grown
// yet, which read back as `unset` rather than being quietly omitted.
const colourGroups: TokenGroup[] = [
  {
    id: 'surfaces',
    title: 'Surfaces',
    kind: 'bg',
    tokens: [
      '--ds-bg-base',
      '--ds-bg-surface',
      '--ds-bg-elevated',
      '--ds-bg-hover',
      '--ds-bg-rail',
      '--ds-bg-panel',
      '--ds-bg-stage',
      '--ds-bg-control',
      '--ds-bg-control-hover',
      '--ds-bg-chip',
    ],
  },
  {
    id: 'text',
    title: 'Text',
    kind: 'text',
    tokens: [
      '--ds-text-primary',
      '--ds-text-secondary',
      '--ds-text-muted',
      '--ds-text-label',
      '--ds-text-dim',
    ],
  },
  {
    id: 'borders',
    title: 'Borders',
    kind: 'border',
    tokens: ['--ds-border', '--ds-border-subtle', '--ds-border-strong', '--ds-border-control'],
  },
  {
    id: 'accent',
    title: 'Accent',
    kind: 'fill',
    tokens: [
      '--ds-accent',
      '--ds-accent-hover',
      '--ds-accent-text',
      '--ds-focus-ring-color',
      '--ds-pane-focus-ring-color',
    ],
  },
  {
    id: 'status',
    title: 'Status',
    kind: 'fill',
    tokens: ['--ds-status-success', '--ds-status-warning', '--ds-status-error', '--ds-status-info'],
  },
]

const radiusTokens = [
  '--ds-radius-xs',
  '--ds-radius-sm',
  '--ds-radius-md',
  '--ds-radius-lg',
  '--ds-radius-window',
  '--ds-radius-surface',
  '--ds-radius-control',
  '--ds-radius-group',
  '--ds-radius-tile',
  '--ds-radius-pill',
]

const shadowTokens = [
  '--ds-shadow-control',
  '--ds-shadow-card',
  '--ds-shadow-window',
  '--ds-shadow-popover',
]

// Rendered as bars at their real height — the point is to SEE 46px vs 28px.
const chromeBarTokens = [
  '--ds-titlebar-h',
  '--ds-statusbar-h',
  '--ds-control-h-xs',
  '--ds-control-h-sm',
  '--ds-control-h-md',
]
// Chrome lengths that are not heights — value readout only. The first two are
// the density axis; `--ds-focus-ring-width` is not on that axis but is the
// section's only other bare length, and a colour swatch cannot express it.
const chromeScalarTokens = ['--ds-density-sp', '--ds-density-font', '--ds-focus-ring-width']

const motionTokens = [
  '--ds-motion-panel',
  '--ds-motion-fast',
  '--ds-motion-label',
  '--ds-motion-fade',
]

// The four sample hues from the mocks, as OKLCH angles — the mocks' HSL hues
// 212/142/38/276 restated in the ramp's own space so the demo keeps showing the
// same four colours. A vault sets `--ds-vault-hue` on itself and re-derives
// `--ds-vault-color` from the contract's chroma/lightness slots — that local
// re-declaration is required because a custom property's `var()` references are
// substituted where the property is DECLARED (`:root`), not where it is read.
const vaultSamples = [
  { id: 'family', hue: '254.1' },
  { id: 'work', hue: '150.5' },
  { id: 'house', hue: '76.9' },
  { id: 'archive', hue: '307.5' },
]

// The identity-hue family first, then the vault aliases that read it. A
// product declares `--ds-hue` at its own root; the readout is where a moved
// hue shows up in every derived slot at once.
const hueTokens = [
  '--ds-hue',
  '--ds-hue-chroma',
  '--ds-hue-lightness',
  '--ds-hue-color',
  '--ds-hue-fg',
  '--ds-vault-hue',
  '--ds-vault-chroma',
  '--ds-vault-lightness',
  '--ds-vault-color',
  '--ds-vault-fg',
  '--ds-vault-offline',
]

const allTokens = [
  ...colourGroups.flatMap((g) => g.tokens),
  ...radiusTokens,
  ...shadowTokens,
  ...chromeBarTokens,
  ...chromeScalarTokens,
  ...motionTokens,
  ...hueTokens,
]

// ── Live token readout.
// Values are read off `<html>` with `getComputedStyle`, so the page reports
// what the cascade actually resolved rather than what the contract claims —
// including `unset` for a token the host's DS layer has not defined.
const resolved = ref<Record<string, string>>({})

function readTokens() {
  const cs = getComputedStyle(document.documentElement)
  const next: Record<string, string> = {}
  for (const token of allTokens) next[token] = cs.getPropertyValue(token).trim()
  resolved.value = next
}

function tokenValue(token: string) {
  return resolved.value[token] || 'unset'
}

onMounted(readTokens)
// Re-read after the attribute or class actually lands on `<html>` — one frame
// after the DOM update, so the computed values are the post-flip ones.
//
// BOTH sources matter, and for the same reason. `isDark` is the `.dark` class;
// `appearance.state` is every data-attribute axis (theme, density, radius,
// shadow, rail, contrast, …). Watching only the first leaves the readout showing the
// PREVIOUS axis's values while the specimens above it have already repainted —
// which reads as "the token did not change" when it plainly did. That is
// exactly the wrong thing for a page whose whole job is reporting what the
// cascade resolved.
const rereadTokens = async () => {
  await nextTick()
  requestAnimationFrame(readTokens)
}
watch(isDark, rereadTokens)
watch(() => appearance.state.value, rereadTokens, { deep: true })

// ── Motion specimens.
// Each token drives a width transition on its own bar; the button flips the
// bar so the curve re-runs on demand (and Playwright can sample it mid-flight).
const motionWide = reactive<Record<string, boolean>>({})
function retriggerMotion(token: string) {
  motionWide[token] = !motionWide[token]
}

// ── Component specimens.
const buttonIntents = ['primary', 'neutral', 'danger', 'ghost', 'link'] as const
const statuses = ['success', 'warning', 'error', 'info', 'neutral'] as const
const controlSizes = ['xs', 'sm', 'md'] as const

const inputValue = ref('scope:family')
const selectValue = ref('Platinum')
const selectItems = ['Platinum', 'Graphite', 'High contrast', 'Flat', 'Mono']
const chipSelected = ref(true)

const tableColumns = [
  { accessorKey: 'vault', header: 'Vault' },
  { accessorKey: 'items', header: 'Items' },
  { accessorKey: 'state', header: 'State' },
]
const tableRows = [
  { vault: 'family', items: 1284, state: 'ready' },
  { vault: 'work', items: 402, state: 'scanning' },
  { vault: 'house', items: 96, state: 'ready' },
  { vault: 'archive', items: 7310, state: 'offline' },
]

// ── Panes specimen.
//
// A live <PaneGroup> driven through its PUBLIC surface only — the same
// constraint every other specimen on this page obeys. Nothing here reaches
// into `@osdlc/panes-vue`; both extensibility proofs are expressed as things an
// application does from outside the package:
//
//   1. `LAB_RIBBON_INDICATOR` is registered through the `indicators` prop, so
//      it appears in the built-in right-click override menu and in the selects
//      below without a single edit to the package.
//   2. The `scopes` pane supplies `#scopes-collapsed`, so its collapsed strip
//      is app content (a mini-rail of tiles) instead of an indicator. That is
//      the pattern the vault mini-rail uses — kept domain-neutral here, because
//      the package layer never says "vault".
//
// The `--pane-*` theming contract is NOT re-declared here: `layouts/default.vue`
// bridges it onto `--ds-*` on `.pane-host`, and custom properties inherit, so
// this nested group picks up the palette AND `--pane-motion-panel` →
// `--ds-motion-panel` for free.

/**
 * An indicator style contributed by APP code. Pure presentation data — no
 * component, no package change — which is the whole claim of the registry.
 */
const LAB_RIBBON_INDICATOR: PaneIndicatorDefinition = {
  id: 'ribbon',
  label: 'Ribbon',
  description: 'app-registered · 30px labelled strip',
  width: 30,
  icon: true,
  showLabel: true,
  grip: true,
}

/** Sentinel for the "no override / follow the layer above" option. */
const INHERIT = '__inherit'

const labPanes: PaneConfig[] = [
  // Fixed + `collapsedWidth`: the escape hatch that lets an app-owned
  // collapsed slot pick its own width, outranking the indicator style.
  {
    id: 'scopes',
    mode: 'fixed',
    width: 170,
    collapsible: true,
    collapsedWidth: 56,
    title: 'Scopes',
  },
  {
    id: 'browse',
    mode: 'resizable',
    width: 200,
    minWidth: 130,
    collapsible: true,
    title: 'Browse',
  },
  { id: 'stage', mode: 'flex', minWidth: 200 },
  {
    id: 'details',
    mode: 'resizable',
    width: 190,
    minWidth: 130,
    collapsible: true,
    side: 'end',
    title: 'Details',
  },
]

/** Panes that actually leave chrome behind — the ones the controls address. */
const collapsiblePanes = labPanes.filter((p) => p.collapsible)

const paneGroupRef = ref<InstanceType<typeof PaneGroup> | null>(null)
/** The controller <PaneGroup> exposes; null until mount. */
const paneCtl = computed(() => paneGroupRef.value?.controller ?? null)

/**
 * Style options come from the REGISTRY, never a literal list — so the
 * app-registered `ribbon` appears in these selects for the same reason it
 * appears in the package's own right-click menu.
 */
const paneStyleOptions = computed(() =>
  (paneCtl.value?.indicators.list() ?? []).filter((d) => !d.hidden),
)

function paneStyleOf(id: string): string {
  return paneCtl.value?.indicatorStyleOf(id) ?? ''
}
function paneOverridden(id: string): boolean {
  const ctl = paneCtl.value
  return !!ctl && id in ctl.indicatorPreference.overrides
}
function paneCollapsed(id: string): boolean {
  return !!paneCtl.value?.state[id]?.collapsed
}
/** The pane's collapsed width, read whether or not it is collapsed now. */
function paneCollapsedWidth(id: string): number {
  return paneCtl.value?.collapsedWidthOf(id) ?? 0
}

/** The user-setting layer: `null` = follow whatever the app configured. */
const paneDefaultStyle = computed(() => paneCtl.value?.indicatorPreference.default ?? INHERIT)

function setPaneDefault(value: string) {
  paneCtl.value?.setIndicatorDefault(value === INHERIT ? null : value)
}
function setPaneOverride(id: string, value: string) {
  const ctl = paneCtl.value
  if (!ctl) return
  if (value === INHERIT) ctl.clearIndicatorOverride(id)
  else ctl.setIndicatorOverride(id, value)
}
function togglePane(id: string) {
  paneCtl.value?.toggle(id)
}
function resetPaneIndicators() {
  const ctl = paneCtl.value
  if (!ctl) return
  ctl.setIndicatorDefault(null)
  for (const id of ctl.order) ctl.clearIndicatorOverride(id)
}

// ── The mini-rail's own state.
// Generic "scope tiles": the collapsed strip stays FUNCTIONAL rather than
// decorative, which is the point of the slot. What a tile means is the app's
// business, so here it means nothing beyond itself.
const scopeTiles = [
  { id: 'alpha', glyph: 'A', label: 'Scope alpha' },
  { id: 'beta', glyph: 'B', label: 'Scope beta' },
  { id: 'gamma', glyph: 'G', label: 'Scope gamma' },
  { id: 'delta', glyph: 'D', label: 'Scope delta' },
]
const selectedScopes = ref<string[]>(['alpha', 'gamma'])
function toggleScope(id: string) {
  selectedScopes.value = selectedScopes.value.includes(id)
    ? selectedScopes.value.filter((s) => s !== id)
    : [...selectedScopes.value, id]
}
function scopeSelected(id: string) {
  return selectedScopes.value.includes(id)
}

const stageRows = ['Ledger.md', 'Roadmap.md', 'Notes/2026-08.md', 'Inbox/scan-0417.pdf']

// ── Scope-item pane specimen.
//
// `<ScopeItemPane>` + `<ScopeItemRail>` render GENERIC scope items — an id, a
// label, a hue, an availability flag. Everything below that reads as domain
// content (the health ring, the path, the err/warn counts, the "Open ▾" menu,
// the badges, the filter chips, the "add" footer) is supplied HERE, from app
// code, through named slots — which is the claim the section exists to prove.
// A real app binding passes its own domain semantics through the same slots;
// this page passes deliberately meaningless ones, because the framework layer
// must not know what a scope item is.
//
// The rail lives in the pane's `#lab-scope-collapsed` slot: the package's own
// custom-collapsed-slot API, no package change and no special case. The slot
// draws tiles only — `Pane.vue` draws the one expand button above them.
//
// The specimen's pane ids are `lab-scope` / `lab-scope-stage` rather than the
// obvious `scope`: `layouts/default.vue` hosts a real `scope` region for hosts
// that claim one, and this page renders INSIDE that layout — two panes
// with one id would make `[data-pane="scope"]` ambiguous for every spec that
// drives either of them.

interface LabScopeItem extends ScopeItem {
  /** Fake domain payload — everything the framework does NOT model. */
  path: string
  health: number
  err: number
  warn: number
  scanned: string
  badges: string[]
}

const scopeItems = ref<LabScopeItem[]>([
  {
    id: 'atlas',
    label: 'Atlas',
    hue: 254.1,
    available: true,
    path: '~/scopes/atlas',
    health: 92,
    err: 0,
    warn: 4,
    scanned: '2m',
    badges: ['Index', 'Sync'],
  },
  {
    id: 'meadow',
    label: 'Meadow',
    hue: 150.5,
    available: true,
    path: '~/scopes/meadow',
    health: 74,
    err: 3,
    warn: 18,
    scanned: '11m',
    badges: ['Index'],
  },
  {
    id: 'kiln',
    label: 'Kiln',
    hue: 76.9,
    available: true,
    path: '~/work/kiln',
    health: 58,
    err: 12,
    warn: 40,
    scanned: '1h',
    badges: ['Sync'],
  },
  {
    id: 'vesper',
    label: 'Vesper',
    hue: 307.5,
    available: false,
    path: '/Volumes/ext/vesper',
    health: 0,
    err: 0,
    warn: 0,
    scanned: '—',
    badges: ['Archive'],
  },
])

// The package's default store. An app is free to bind its own refs instead —
// the components are controlled, so this is convenience, not coupling.
const scopeSelection = useScopeSelection({
  items: scopeItems,
  scope: ['atlas', 'kiln'],
})
// Destructured so the template auto-unwraps them — `v-model:scope` then writes
// straight back into the store's own ref.
const { scope: scopeIds, focused: scopeFocused, effectiveScope } = scopeSelection

/**
 * Slot props carry the FRAMEWORK's `ScopeItem`, which is all the framework
 * knows. The app re-joins its own record by id — the same move the host's
 * binding makes against its vault registry (`ShellVaultScopePane.vue`).
 */
function labItem(item: ScopeItem): LabScopeItem {
  return scopeItems.value.find((entry) => entry.id === item.id) ?? (item as LabScopeItem)
}

function setItemAvailability(id: string, available: boolean) {
  const item = scopeItems.value.find((entry) => entry.id === id)
  if (item) item.available = available
}
function toggleItemAvailability(id: string) {
  const item = scopeItems.value.find((entry) => entry.id === id)
  if (item) setItemAvailability(id, !(item.available !== false))
}

/**
 * App-supplied test hooks, through the components' `itemAttrs` strategy — the
 * seam that lets a consumer tag generated rows without forking the component.
 * The package's own `data-scope-*` hooks are untouched underneath.
 */
function scopeCardAttrs(item: ScopeItem, part: 'root' | 'toggle' | 'focus') {
  if (part === 'root') return { 'data-lab-scope-item': item.id, 'data-lab-scope-card': '' }
  if (part === 'toggle') return { 'data-lab-scope-toggle': '' }
  return { 'data-lab-scope-focus': '' }
}
function scopeTileAttrs(item: ScopeItem) {
  return { 'data-lab-scope-item': item.id, 'data-lab-scope-tile': '' }
}

/** Domain tooltip wording — a strategy prop, not a framework string. */
function scopeItemTitle(item: ScopeItem, state: { inScope: boolean; focused: boolean }) {
  if (item.available === false) return `${item.label} — offline`
  return `${item.label} — ${state.inScope ? 'in scope' : 'not in scope'} · ⌖ focuses`
}

/**
 * The mock's health ring, drawn from app code. Geometry is the mock's:
 * `r = (size - 7) / 2`, 4.5px stroke, rotated -90° so it fills clockwise
 * from noon. Colours are status tokens, so it follows every theme.
 */
const RING_SIZE = 40
const ringGeometry = computed(() => {
  const r = (RING_SIZE - 7) / 2
  return { r, c: 2 * Math.PI * r, mid: RING_SIZE / 2 }
})
function ringOffset(health: number) {
  return ringGeometry.value.c * (1 - health / 100)
}
function healthColor(health: number) {
  if (health >= 80) return 'var(--ds-status-success)'
  if (health >= 65) return 'var(--ds-status-warning)'
  return 'var(--ds-status-error)'
}

const scopePanes: PaneConfig[] = [
  // 258px + a 56px collapsed strip are the mock's own `.vpane` / `.vmini`
  // widths. `collapsedWidth` is what makes the rail 56px rather than an
  // indicator width — the app owns the strip, so the app owns its size.
  {
    id: 'lab-scope',
    mode: 'fixed',
    width: 258,
    collapsible: true,
    collapsedWidth: 56,
    title: 'Scope',
  },
  { id: 'lab-scope-stage', mode: 'flex', minWidth: 180 },
]
const scopeGroupRef = ref<InstanceType<typeof PaneGroup> | null>(null)
const scopeCtl = computed(() => scopeGroupRef.value?.controller ?? null)
const scopePaneCollapsed = computed(() => !!scopeCtl.value?.state['lab-scope']?.collapsed)
function toggleScopePane() {
  scopeCtl.value?.toggle('lab-scope')
}

// ── The titlebar cluster — the real-code version of the `lab-titlebar.html`
// study .
//
// This section renders exactly what SHIPPED: V2 breadcrumb + S3
// ghost-with-dots, plus the other two selectable path variants (V1 chips, V3
// fused) — because a lab of five options is a study, and a lab of the built
// ones is a regression surface. The boxed look of M4–M7 was a CSS class
// collision, not a design; it is not reproduced here. V4 (slash) and V5
// (scope-first) are recommendations for a responsive fallback and the
// standalone app respectively; neither exists yet, so neither is drawn.

/** The mock's own sample path: app ▸ scope ▸ pin ▸ experience ▸ sub-function. */
const labPathScope = computed(() =>
  ['atlas', 'kiln'].map((id) => {
    const item = scopeItems.value.find((entry) => entry.id === id)
    return { id, hue: item?.hue, label: item?.label ?? id }
  }),
)

function labPathSegments(variant: PathVariant): PathSegment[] {
  const tag = (id: string) => ({ 'data-lab-path-segment': `${variant}:${id}` })
  return [
    {
      id: 'app',
      kind: 'app',
      label: 'Checks',
      title: 'Checks — the sample app segment',
      onSelect: () => labPathClick('app'),
      attrs: tag('app'),
    },
    {
      id: 'scope',
      kind: 'scope',
      label: `${labPathScope.value.length} items`,
      dots: labPathScope.value,
      title: labPathScope.value.map((dot) => dot.label).join(' + '),
      onSelect: () => labPathClick('scope'),
      attrs: tag('scope'),
    },
    {
      id: 'pin',
      kind: 'pin',
      label: 'Journal',
      icon: 'i-lucide-folder',
      title: 'Subtree pin — click to unpin',
      onSelect: () => labPathClick('pin'),
      attrs: tag('pin'),
    },
    {
      id: 'experience',
      kind: 'experience',
      label: 'Checks',
      title: 'Active experience',
      attrs: tag('experience'),
    },
    { id: 'leaf', kind: 'leaf', label: 'Dashboard', attrs: tag('leaf') },
  ]
}

/** Last segment clicked, so the spec can assert a click ACTED rather than just landed. */
const labPathClicked = ref('none')
function labPathClick(id: string) {
  labPathClicked.value = id
}

const labPathVariants: {
  id: PathVariant
  title: string
  tag: string
  warn: boolean
  note: string
}[] = [
  {
    id: 'chips',
    title: 'Chips',
    tag: 'the M4–M7 look',
    warn: true,
    note: 'The accidental baseline, formalized. Boxes make every segment look like a control — they are clickable, so the affordance is honest — but four chips plus separators is the heaviest treatment here, and the chip fill competes with the search control and the toggle group to its right.',
  },
  {
    id: 'crumb',
    title: 'Breadcrumb',
    tag: 'default',
    warn: false,
    note: 'No boxes: text weight carries the hierarchy (app bold → middle muted → current semi-bold), hover reveals clickability, and the scope segment absorbs the identity dots so colour rides along at zero extra width.',
  },
  {
    id: 'fused',
    title: 'Fused',
    tag: 'one control',
    warn: false,
    note: 'A single hairline-bordered strip with internal dividers — reads as one object, like a macOS path control. More contained than the breadcrumb, slightly heavier.',
  },
]

/** The live registry readout: what `useContextPath()` composed for this route. */
const labLivePath = useContextPath()

/**
 * EXTENSIBILITY PROOF for §2b.1: a segment registered from page-level code,
 * with no edit to any component, appearing in the composed path the real
 * titlebar renders. Registering also has to be reversible, so the same button
 * unregisters.
 */
const labPinRegistered = ref(false)
let labPinDispose: (() => void) | null = null
function toggleLabPinProvider() {
  if (labPinDispose) {
    labPinDispose()
    labPinDispose = null
    labPinRegistered.value = false
    return
  }
  labPinDispose = registerPathSegments({
    id: 'lab.pin',
    order: PATH_SEGMENT_ORDER.pin,
    segments: () => ({
      id: 'lab-pin',
      kind: 'pin',
      label: 'Lab pin',
      icon: 'i-lucide-folder',
      title: 'Registered from the lab page — click to unregister',
      onSelect: () => toggleLabPinProvider(),
      attrs: { 'data-lab-path-segment': 'live:pin' },
    }),
  })
  labPinRegistered.value = true
}
onUnmounted(() => labPinDispose?.())

const labSearchRecent = computed(() => [
  { id: 'q1', label: 'schema violations', detail: '12 hits', dot: labPathScope.value[0] },
  { id: 'q2', label: 'empty notes', detail: '3 hits', dot: labPathScope.value[1] },
])
const labSearchSubmitted = ref('none')
</script>

<template>
  <DsPage>
    <DsPageHeader
      title="Design system lab"
      subtitle="Every --ds-* token and D* component, rendered from the public package API only."
      icon="i-lucide-flask-conical"
    />

    <DsToolbar data-lab="controls">
      <template #leading>
        <span class="lab-mono text-xs text-(--ds-text-secondary)">
          mode:
          <span data-lab-theme>{{ resolvedTheme }}</span>
        </span>
      </template>
      <span class="text-xs text-(--ds-text-muted)">
        Unlisted page — not in nav, not in the ⌘K palette.
      </span>
      <template #trailing>
        <DsButton intent="neutral" size="xs" data-lab-control="theme-toggle" @click="toggleTheme()">
          Toggle light / dark
        </DsButton>
      </template>
    </DsToolbar>

    <!-- A · Live appearance state ---------------------------------------- -->
    <DsSurfaceSection
      data-lab="appearance"
      title="Appearance — live root state"
      description="Drives useAppearance(), which stamps <html>. A lab affordance; the Settings surface is Phase 8."
    >
      <div class="flex flex-wrap items-end gap-3">
        <label
          v-for="axis in axisControls"
          :key="String(axis.id)"
          class="flex min-w-0 flex-col gap-1"
        >
          <span class="text-[11px] font-medium text-(--ds-text-secondary)">{{ axis.label }}</span>
          <select
            :data-lab-appearance="axis.id"
            :value="axis.current()"
            class="h-(--ds-control-h-sm) rounded-(--ds-radius-control) border border-(--ds-border-control) bg-(--ds-bg-control) px-2 text-xs text-(--ds-text-primary)"
            @change="setAxis(axis.id, $event.target as HTMLSelectElement)"
          >
            <option v-for="option in axis.options()" :key="option.value" :value="option.value">
              {{ option.label }}
            </option>
          </select>
        </label>

        <DsButton
          intent="neutral"
          size="xs"
          data-lab-control="appearance-reset"
          @click="appearance.reset()"
        >
          Reset
        </DsButton>
      </div>

      <!-- The readout is the point of the section: defaults REMOVE their
           attribute, so "absent" is a first-class state a human can see. -->
      <div class="flex flex-wrap gap-x-4 gap-y-1">
        <code
          v-for="axis in axisControls"
          :key="String(axis.id)"
          :data-lab-attr="axis.attribute"
          class="lab-mono text-[10px] text-(--ds-text-muted)"
        >
          {{ axis.attribute }} =
          <span data-lab-attr-value>{{ stampedAttributes[axis.attribute] ?? 'absent' }}</span>
        </code>
      </div>
    </DsSurfaceSection>

    <!-- B · Theme × density matrix --------------------------------------- -->
    <DsSurfaceSection
      data-lab="matrix"
      title="Theme × density matrix"
      :description="`${matrixCells.length} cells — every registered theme × density, each a wrapper carrying data-theme / data-density. The light-dark axis is this page screenshotted twice.`"
    >
      <!-- One column per density, DERIVED. A literal `grid-cols-N` silently
           mis-seats every header the next time the density axis gains a
           value. -->
      <div
        class="grid gap-2"
        :style="{ gridTemplateColumns: `repeat(${matrixDensities.length}, minmax(0, 1fr))` }"
      >
        <p
          v-for="density in matrixDensities"
          :key="`head-${density.value}`"
          class="text-[11px] font-medium tracking-wide text-(--ds-text-label) uppercase"
        >
          {{ density.label }}
        </p>

        <div
          v-for="cell in matrixCells"
          :key="cell.id"
          :data-lab-cell="cell.id"
          :data-lab-cell-theme="cell.theme"
          :data-lab-cell-density="cell.density"
          :data-theme="cell.themeAttr"
          :data-density="cell.densityAttr"
          :class="{ dark: isDark }"
          class="flex min-w-0 flex-col overflow-hidden rounded-(--ds-radius-surface) border border-(--ds-border) bg-(--ds-bg-base) text-(length:--ds-density-font) shadow-(--ds-shadow-card)"
        >
          <!-- Titlebar: drawn at the cell's own --ds-titlebar-h, so the density
               column is legible as geometry rather than as a label. -->
          <div
            data-lab-cell-titlebar
            class="flex shrink-0 items-center gap-1.5 border-b border-(--ds-border) bg-(--ds-bg-rail) px-2"
            :style="{ height: 'var(--ds-titlebar-h)' }"
          >
            <span
              v-for="hue in cellVaultHues"
              :key="hue"
              data-lab-cell-vault
              :data-lab-cell-vault-hue="hue"
              class="size-2 shrink-0 rounded-(--ds-radius-pill)"
              :style="vaultDotStyle(hue)"
            />
            <span class="truncate text-[11px] font-medium text-(--ds-text-primary)">
              {{ cell.themeLabel }}
            </span>
            <span class="ml-auto truncate text-[10px] text-(--ds-text-muted)">
              {{ cell.densityLabel }}
            </span>
          </div>

          <div class="flex flex-1 flex-col gap-2 p-2">
            <!-- Surface tiers. Under Mono every one of these is one colour. -->
            <div class="flex gap-1">
              <span
                v-for="token in cellSurfaces"
                :key="token"
                :data-lab-cell-surface="token"
                :title="token"
                class="h-5 flex-1 rounded-(--ds-radius-xs) border border-(--ds-border-subtle)"
                :style="{ background: `var(${token})` }"
              />
            </div>

            <!-- Text tiers. -->
            <div class="flex items-baseline gap-2">
              <span
                v-for="token in cellTextTiers"
                :key="token"
                :data-lab-cell-text="token"
                :title="token"
                class="text-[11px] font-medium"
                :style="{ color: `var(${token})` }"
              >
                Aa
              </span>
              <code class="lab-mono ml-auto truncate text-[9px] text-(--ds-text-dim)">
                {{ cell.id }}
              </code>
            </div>

            <!-- Accent chip + primary button: the Tier-2 derived slots, which
                 only track a subtree theme because the derived block names
                 `[data-theme]` alongside `:root` / `.dark`. -->
            <div class="flex flex-wrap items-center gap-1.5">
              <span
                data-lab-cell-accent
                class="rounded-(--ds-radius-pill) border px-2 py-0.5 text-[10px] font-medium"
                :style="{
                  background: 'var(--ds-chip-on-bg)',
                  borderColor: 'var(--ds-chip-on-border)',
                  color: 'var(--ds-accent)',
                }"
              >
                accent
              </span>
              <button
                type="button"
                data-lab-cell-button
                class="rounded-(--ds-radius-control) border px-2 text-[10px] font-medium"
                :style="{
                  height: 'var(--ds-control-h-xs)',
                  background: 'var(--ds-button-primary-bg)',
                  borderColor: 'var(--ds-button-primary-border)',
                  color: 'var(--ds-accent-fg)',
                }"
              >
                Scan
              </button>
              <span
                data-lab-cell-control
                class="rounded-(--ds-radius-control) border border-(--ds-border-control) bg-(--ds-bg-control) px-2 py-0.5 text-[10px] text-(--ds-text-secondary)"
              >
                Open
              </span>
            </div>
          </div>

          <div
            data-lab-cell-statusbar
            class="flex shrink-0 items-center border-t border-(--ds-border) bg-(--ds-bg-rail) px-2 text-[10px] text-(--ds-text-muted)"
            :style="{ height: 'var(--ds-statusbar-h)' }"
          >
            <span class="truncate">4 vaults</span>
          </div>
        </div>
      </div>
    </DsSurfaceSection>

    <!-- C · Panes ------------------------------------------------------- -->
    <DsSurfaceSection
      data-lab="panes"
      title="Panes — collapse, indicators, overrides"
      description="A live <PaneGroup>. Collapsed panes leave a registered indicator behind, or app content via the collapsed slot. Right-click an indicator for the package's own override menu."
    >
      <!-- Controls. The global select writes the USER-SETTING layer; each
           per-pane select writes a PER-PANE OVERRIDE, which is the more
           specific layer and therefore survives a change to the global one. -->
      <div class="flex flex-wrap items-end gap-3">
        <label class="flex min-w-0 flex-col gap-1">
          <span class="text-[11px] font-medium text-(--ds-text-secondary)">Global default</span>
          <select
            data-lab-pane-control="global-indicator"
            :value="paneDefaultStyle"
            class="h-(--ds-control-h-sm) rounded-(--ds-radius-control) border border-(--ds-border-control) bg-(--ds-bg-control) px-2 text-xs text-(--ds-text-primary)"
            @change="setPaneDefault(($event.target as HTMLSelectElement).value)"
          >
            <option :value="INHERIT">Follow app config</option>
            <option v-for="style in paneStyleOptions" :key="style.id" :value="style.id">
              {{ style.label }}
            </option>
          </select>
        </label>

        <label
          v-for="pane in collapsiblePanes"
          :key="`override-${pane.id}`"
          class="flex min-w-0 flex-col gap-1"
        >
          <span class="text-[11px] font-medium text-(--ds-text-secondary)">
            {{ pane.title }} override
          </span>
          <select
            :data-lab-pane-control="`indicator-${pane.id}`"
            :value="paneOverridden(pane.id) ? paneStyleOf(pane.id) : INHERIT"
            class="h-(--ds-control-h-sm) rounded-(--ds-radius-control) border border-(--ds-border-control) bg-(--ds-bg-control) px-2 text-xs text-(--ds-text-primary)"
            @change="setPaneOverride(pane.id, ($event.target as HTMLSelectElement).value)"
          >
            <option :value="INHERIT">Inherit</option>
            <option v-for="style in paneStyleOptions" :key="style.id" :value="style.id">
              {{ style.label }}
            </option>
          </select>
        </label>

        <DsButton
          intent="neutral"
          size="xs"
          data-lab-pane-control="reset-indicators"
          @click="resetPaneIndicators()"
        >
          Reset indicators
        </DsButton>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <DsButton
          v-for="pane in collapsiblePanes"
          :key="`toggle-${pane.id}`"
          intent="neutral"
          size="xs"
          :data-lab-pane-control="`toggle-${pane.id}`"
          @click="togglePane(pane.id)"
        >
          {{ paneCollapsed(pane.id) ? 'Expand' : 'Collapse' }} {{ pane.title }}
        </DsButton>
      </div>

      <!-- Resolved-style readout, one row per collapsible pane. This is the
           precedence chain made visible: `overridden` means the value came
           from the per-pane layer rather than from the global default. -->
      <div class="flex flex-wrap gap-x-4 gap-y-1">
        <code
          v-for="pane in collapsiblePanes"
          :key="`readout-${pane.id}`"
          :data-lab-pane="pane.id"
          :data-lab-pane-indicator="paneStyleOf(pane.id)"
          :data-lab-pane-overridden="paneOverridden(pane.id) ? 'true' : 'false'"
          :data-lab-pane-collapsed="paneCollapsed(pane.id) ? 'true' : 'false'"
          class="lab-mono text-[10px] text-(--ds-text-muted)"
        >
          {{ pane.id }} =
          <span data-lab-pane-style>{{ paneStyleOf(pane.id) }}</span>
          <span v-if="paneOverridden(pane.id)">(override)</span>
          · {{ paneCollapsedWidth(pane.id) }}px collapsed
        </code>
      </div>

      <div
        class="h-72 overflow-hidden rounded-(--ds-radius-surface) border border-(--ds-border)"
        data-lab-pane-stage
      >
        <PaneGroup ref="paneGroupRef" :panes="labPanes" :indicators="[LAB_RIBBON_INDICATOR]">
          <!-- The extensibility proof: app content in the collapsed strip.
               No indicator renders for this pane at all, and the way back out
               is the pane's own expand button, not one the slot draws. -->
          <template #scopes-collapsed>
            <div
              data-lab-mini-rail
              class="flex h-full flex-col items-center gap-1.5 bg-(--ds-bg-rail) py-2"
            >
              <button
                v-for="tile in scopeTiles"
                :key="tile.id"
                type="button"
                :data-lab-scope-tile="tile.id"
                :data-lab-scope-selected="scopeSelected(tile.id) ? 'true' : 'false'"
                :aria-pressed="scopeSelected(tile.id)"
                :title="tile.label"
                class="flex size-8 items-center justify-center rounded-(--ds-radius-tile) border text-[11px] font-semibold"
                :class="
                  scopeSelected(tile.id)
                    ? 'border-(--ds-accent) bg-(--ds-bg-hover) text-(--ds-accent-text)'
                    : 'border-(--ds-border-control) bg-(--ds-bg-control) text-(--ds-text-muted)'
                "
                @click.stop="toggleScope(tile.id)"
              >
                {{ tile.glyph }}
              </button>
            </div>
          </template>

          <template #scopes>
            <div data-lab-pane-body="scopes" class="flex flex-col gap-1 p-2">
              <button
                v-for="tile in scopeTiles"
                :key="tile.id"
                type="button"
                :data-lab-scope-row="tile.id"
                class="flex items-center gap-2 rounded-(--ds-radius-sm) px-2 py-1 text-left text-xs text-(--ds-text-secondary) hover:bg-(--ds-bg-hover)"
                @click="toggleScope(tile.id)"
              >
                <DsStatusDot :status="scopeSelected(tile.id) ? 'success' : 'neutral'" />
                <span class="truncate">{{ tile.label }}</span>
              </button>
            </div>
          </template>

          <template #browse>
            <div data-lab-pane-body="browse" class="flex flex-col gap-1 p-2">
              <p
                v-for="row in stageRows"
                :key="row"
                class="truncate rounded-(--ds-radius-sm) px-2 py-1 text-xs text-(--ds-text-secondary)"
              >
                {{ row }}
              </p>
            </div>
          </template>

          <template #stage>
            <div data-lab-pane-body="stage" class="flex flex-col gap-2 p-3">
              <p class="text-xs font-medium text-(--ds-text-primary)">Stage</p>
              <p class="text-xs text-(--ds-text-muted)">
                Peek overlays this column absolutely — its width must not move.
              </p>
              <!-- Read from a DIFFERENT pane than the mini-rail that writes it:
                   the collapsed slot carries real app state, not decoration. -->
              <p class="text-xs text-(--ds-text-secondary)">
                in scope:
                <span data-lab-scope-count>{{ selectedScopes.length }}</span>
              </p>
              <DsStatTile label="In scope" :value="selectedScopes.length" hint="scope tiles" />
            </div>
          </template>

          <template #details>
            <div data-lab-pane-body="details" class="flex flex-col gap-2 p-3">
              <p class="text-xs font-medium text-(--ds-text-primary)">Details</p>
              <p class="text-xs text-(--ds-text-muted)">Docked on the end edge.</p>
            </div>
          </template>
        </PaneGroup>
      </div>
    </DsSurfaceSection>

    <!-- D · Scope-item pane --------------------------------------------- -->
    <DsSurfaceSection
      data-lab="scope-pane"
      title="Scope items — cards ⇄ mini-rail"
      description="A domain-agnostic pane over { id, label, hue, available }. The ring, path, counts, Open ▾ and badges are all app slots; the framework supplies layout, selection and hue."
    >
      <div class="flex flex-wrap items-end gap-3">
        <DsButton
          intent="neutral"
          size="xs"
          data-lab-scope-control="toggle-pane"
          @click="toggleScopePane()"
        >
          {{ scopePaneCollapsed ? 'Expand' : 'Collapse' }} to mini-rail
        </DsButton>

        <!-- Availability is app state: the framework only reads the flag and
             swaps the hue ramp for the flat offline stop. -->
        <DsButton
          v-for="item in scopeItems"
          :key="`avail-${item.id}`"
          intent="neutral"
          size="xs"
          :data-lab-scope-control="`availability-${item.id}`"
          @click="toggleItemAvailability(item.id)"
        >
          {{ item.available === false ? 'Restore' : 'Offline' }} {{ item.label }}
        </DsButton>

        <DsButton
          intent="neutral"
          size="xs"
          data-lab-scope-control="clear-focus"
          :disabled="!scopeFocused"
          @click="scopeSelection.clearFocus()"
        >
          Clear focus
        </DsButton>
      </div>

      <!-- The selection model made visible: scope is a SET, focus is one item,
           and `effectiveScope` is what a read would actually run against. -->
      <div class="flex flex-wrap gap-x-4 gap-y-1">
        <code class="lab-mono text-[10px] text-(--ds-text-muted)" data-lab-scope-state="scope">
          scope = [
          <span data-lab-scope-value>{{ scopeIds.join(', ') }}</span>
          ]
        </code>
        <code class="lab-mono text-[10px] text-(--ds-text-muted)" data-lab-scope-state="focused">
          focused =
          <span data-lab-scope-value>{{ scopeFocused ?? 'none' }}</span>
        </code>
        <code class="lab-mono text-[10px] text-(--ds-text-muted)" data-lab-scope-state="effective">
          effective = [
          <span data-lab-scope-value>{{ effectiveScope.join(', ') }}</span>
          ]
        </code>
      </div>

      <div
        class="h-[36rem] overflow-hidden rounded-(--ds-radius-surface) border border-(--ds-border)"
        data-lab-scope-stage
      >
        <PaneGroup ref="scopeGroupRef" :panes="scopePanes">
          <template #lab-scope>
            <ScopeItemPane
              v-model:scope="scopeIds"
              v-model:focused="scopeFocused"
              :items="scopeItems"
              :item-title="scopeItemTitle"
              :item-attrs="scopeCardAttrs"
              label="Lab scope items"
            >
              <!-- Filter chips: domain furniture, so they arrive as a slot. -->
              <template #toolbar>
                <DsFilterChip :selected="true">All</DsFilterChip>
                <DsFilterChip :selected="false">Attention</DsFilterChip>
              </template>

              <!-- The mock's 40px health ring, drawn by APP code. Offline
                   items get the app's own glyph instead. -->
              <template #item-lead="{ item, available }">
                <span
                  v-if="!available"
                  class="flex size-10 items-center justify-center text-(--ds-text-dim)"
                  title="Offline"
                >
                  <UIcon name="i-lucide-moon" class="size-4.5" />
                </span>
                <span v-else class="relative flex shrink-0 items-center justify-center">
                  <svg :width="RING_SIZE" :height="RING_SIZE">
                    <circle
                      :cx="ringGeometry.mid"
                      :cy="ringGeometry.mid"
                      :r="ringGeometry.r"
                      fill="none"
                      stroke="var(--ds-border)"
                      stroke-width="4.5"
                    />
                    <circle
                      :cx="ringGeometry.mid"
                      :cy="ringGeometry.mid"
                      :r="ringGeometry.r"
                      fill="none"
                      :stroke="healthColor(labItem(item).health)"
                      stroke-width="4.5"
                      stroke-linecap="round"
                      :stroke-dasharray="ringGeometry.c"
                      :stroke-dashoffset="ringOffset(labItem(item).health)"
                      :transform="`rotate(-90 ${ringGeometry.mid} ${ringGeometry.mid})`"
                    />
                  </svg>
                  <span
                    class="absolute text-[11px] font-bold"
                    :style="{ color: healthColor(labItem(item).health) }"
                  >
                    {{ labItem(item).health }}
                  </span>
                </span>
              </template>

              <template #item-subtitle="{ item }">{{ labItem(item).path }}</template>

              <template #item-meta="{ item }">
                <template v-if="item.available !== false">
                  <span>
                    <span
                      class="font-semibold"
                      :style="{
                        color:
                          labItem(item).err > 0
                            ? 'var(--ds-status-error-ink)'
                            : 'var(--ds-text-secondary)',
                      }"
                    >
                      {{ labItem(item).err }}
                    </span>
                    err
                  </span>
                  <span>
                    <span class="font-semibold text-(--ds-text-secondary)">
                      {{ labItem(item).warn }}
                    </span>
                    warn
                  </span>
                  <span>⟳ {{ labItem(item).scanned }}</span>
                </template>
                <span v-else>offline</span>
              </template>

              <template #item-actions="{ item }">
                <button
                  type="button"
                  :data-lab-scope-open="item.id"
                  class="rounded-(--ds-radius-control) border border-(--ds-border-control) bg-(--ds-bg-control) px-1.5 py-px text-[9.5px] text-(--ds-text-secondary)"
                  @click.stop
                >
                  Open ▾
                </button>
              </template>

              <template #item-badges="{ item }">
                <span
                  v-for="badge in labItem(item).badges"
                  :key="badge"
                  class="rounded-(--ds-radius-xs) border border-(--ds-border-subtle) bg-(--ds-bg-chip) px-1.5 py-px text-[9.5px] text-(--ds-text-secondary)"
                >
                  {{ badge }}
                </span>
              </template>

              <template #footer>
                <DsButton intent="neutral" size="xs" class="w-full justify-center">
                  ＋ Add item…
                </DsButton>
              </template>
            </ScopeItemPane>
          </template>

          <!-- THE MINI-RAIL, through the panes package's public collapsed slot.
               Mounted only while collapsed: the rail is meaningless expanded.
               Its tiles share `[data-lab-scope-tile]` with the panes section's
               always-mounted mini-rail, so specs query that hook within one section. -->
          <template #lab-scope-collapsed="{ pane }">
            <ScopeItemRail
              v-if="pane.collapsed"
              v-model:scope="scopeIds"
              v-model:focused="scopeFocused"
              :items="scopeItems"
              :item-title="scopeItemTitle"
              :item-attrs="scopeTileAttrs"
              label="Lab scope items"
            />
          </template>

          <template #lab-scope-stage>
            <div class="flex flex-col gap-2 p-3" data-lab-scope-readout>
              <p class="text-xs font-medium text-(--ds-text-primary)">Scoped read</p>
              <p class="text-xs text-(--ds-text-muted)">
                What a read would run against — focus wins over the scope set, and unavailable items
                drop out on their own.
              </p>
              <DsStatTile label="In scope" :value="effectiveScope.length" hint="effective" />
            </div>
          </template>
        </PaneGroup>
      </div>
    </DsSurfaceSection>

    <!-- E · Titlebar cluster ------------------------------------------- -->
    <DsSurfaceSection
      data-lab="titlebar"
      title="Titlebar cluster — path, search, layout control"
      description="The real-code lab-titlebar.html: each shipped treatment at real size, light and dark, so they can be judged side by side."
    >
      <div class="flex flex-wrap items-center gap-3">
        <DsButton
          intent="neutral"
          size="xs"
          data-lab-path-control="register-pin"
          @click="toggleLabPinProvider()"
        >
          {{ labPinRegistered ? 'Unregister' : 'Register' }} a pin segment
        </DsButton>
        <code class="lab-mono text-[10px] text-(--ds-text-muted)" data-lab-path-live>
          useContextPath() = [
          <span data-lab-path-live-value>
            {{ labLivePath.map((segment) => segment.id).join(', ') || '—' }}
          </span>
          ]
        </code>
        <code class="lab-mono text-[10px] text-(--ds-text-muted)" data-lab-path-clicked>
          last click =
          <span data-lab-path-clicked-value>{{ labPathClicked }}</span>
        </code>
        <code class="lab-mono text-[10px] text-(--ds-text-muted)" data-lab-search-submitted>
          search ↩ =
          <span data-lab-search-submitted-value>{{ labSearchSubmitted }}</span>
        </code>
      </div>

      <!-- Path treatments. `.dark` on the wrapper, not on the root: the
           derived-token tier is declared at `:root, .dark, [data-theme]`, so a
           dark subtree re-seeds AND re-derives. -->
      <div
        v-for="variant in labPathVariants"
        :key="variant.id"
        class="lab-titlebar-row"
        :data-lab-titlebar-variant="variant.id"
      >
        <div class="flex items-baseline gap-2.5 px-4 pt-2.5">
          <b class="text-[13px] text-(--ds-text-primary)">{{ variant.title }}</b>
          <span
            class="rounded-(--ds-radius-xs) px-1.5 py-0.5 text-[9px] font-bold tracking-wider uppercase"
            :class="
              variant.warn
                ? 'bg-(--ds-status-warning)/12 text-(--ds-status-warning-ink)'
                : 'bg-(--ds-accent)/12 text-(--ds-accent-text)'
            "
          >
            {{ variant.tag }}
          </span>
        </div>
        <p class="max-w-[88ch] px-4 pb-3 text-[11.5px] leading-relaxed text-(--ds-text-secondary)">
          {{ variant.note }}
        </p>

        <div
          v-for="mode in ['light', 'dark']"
          :key="mode"
          :class="mode === 'dark' ? 'dark' : undefined"
          :data-lab-titlebar-bar="variant.id"
          :data-lab-titlebar-mode="mode"
        >
          <ShellTitlebar>
            <template #path>
              <ShellContextPath
                :segments="labPathSegments(variant.id)"
                :variant="variant.id"
                :label="`${variant.title} path`"
              />
            </template>
            <template #search>
              <ShellSearchIndicator :dots="labPathScope" />
            </template>
            <template #trailing>
              <span class="text-[9px] tracking-wide text-(--ds-text-dim)">{{ mode }}</span>
            </template>
          </ShellTitlebar>
        </div>
      </div>

      <!-- The two controls on their own, so they can be measured without a
           path beside them. -->
      <div class="lab-titlebar-row" data-lab-titlebar-variant="controls">
        <div class="flex items-baseline gap-2.5 px-4 pt-2.5">
          <b class="text-[13px] text-(--ds-text-primary)">Ghost search + layout control</b>
          <span
            class="rounded-(--ds-radius-xs) bg-(--ds-accent)/12 px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-(--ds-accent-text) uppercase"
          >
            default
          </span>
        </div>
        <p class="max-w-[88ch] px-4 pb-3 text-[11.5px] leading-relaxed text-(--ds-text-secondary)">
          Borderless until hover, and carrying the same identity dots the path carries — the control
          answers “search what?” without being opened. The layout menu's panel toggles drive the
          shell's real pane controller, so collapsing a pane by dragging its divider is reflected
          here.
        </p>
        <div
          v-for="mode in ['light', 'dark']"
          :key="mode"
          :class="mode === 'dark' ? 'dark' : undefined"
          data-lab-titlebar-bar="controls"
          :data-lab-titlebar-mode="mode"
        >
          <ShellTitlebar>
            <template #path><span /></template>
            <template #search>
              <span data-lab-search>
                <ShellSearchIndicator
                  :dots="labPathScope"
                  :recent="labSearchRecent"
                  @submit="(query) => (labSearchSubmitted = query)"
                />
              </span>
            </template>
            <template #layout>
              <span data-lab-layout-control>
                <ShellLayoutControl />
              </span>
            </template>
          </ShellTitlebar>
        </div>
      </div>

      <!-- The merged direction, as Agent Pants' window really runs it
           (`titleBarStyle: 'Overlay'`) — experience strip in the middle
           included, since that strip is what covers the bar's drag region. -->
      <div class="lab-titlebar-row" data-lab-titlebar-variant="overlay">
        <div class="flex items-baseline gap-2.5 px-4 pt-2.5">
          <b class="text-[13px] text-(--ds-text-primary)">Merged into the OS title row</b>
          <span
            class="rounded-(--ds-radius-xs) bg-(--ds-status-warning)/12 px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-(--ds-status-warning-ink) uppercase"
          >
            simulated
          </span>
        </div>
        <p class="max-w-[88ch] px-4 pb-3 text-[11.5px] leading-relaxed text-(--ds-text-secondary)">
          A stock decorated window (above) runs this bar as a command deck under a separately
          OS-drawn titlebar. Here `overlay` is set: the leading gap is the region a real
          `titleBarStyle: 'Overlay'` window reserves for macOS's own traffic lights — this component
          never paints them, so a browser can only simulate the reservation, not the lights
          themselves. The layout control keeps its usual spot on the right, now sharing this one row
          with them instead of a bar beneath them.
        </p>
        <div
          v-for="mode in ['light', 'dark']"
          :key="mode"
          :class="mode === 'dark' ? 'dark' : undefined"
          data-lab-titlebar-bar="overlay"
          :data-lab-titlebar-mode="mode"
        >
          <ShellTitlebar overlay>
            <template #path><span /></template>
            <template #search>
              <span data-lab-search>
                <ShellSearchIndicator :dots="labPathScope" />
              </span>
            </template>
            <template #center>
              <ShellExperienceStrip overlay />
            </template>
          </ShellTitlebar>
        </div>
      </div>
    </DsSurfaceSection>

    <!-- The specimen sheet. Screenshotted as one element per theme, so a human
         can judge each theme on the full token contract rather than on a
         matrix thumbnail. -->
    <div data-lab-sheet class="flex flex-col gap-4">
      <!-- 1 · Colour roles ------------------------------------------------- -->
      <DsSurfaceSection
        data-lab="colour-roles"
        title="Colour roles"
        description="Resolved live from getComputedStyle(document.documentElement)."
      >
        <div v-for="group in colourGroups" :key="group.id" :data-lab-group="group.id">
          <p class="mb-2 text-xs font-medium text-(--ds-text-secondary)">{{ group.title }}</p>
          <div class="grid grid-cols-[repeat(auto-fill,minmax(150px,1fr))] gap-3">
            <div
              v-for="token in group.tokens"
              :key="token"
              :data-lab-token="token"
              class="flex min-w-0 flex-col gap-1"
            >
              <div
                v-if="group.kind === 'bg' || group.kind === 'fill'"
                class="h-11 w-full rounded-(--ds-radius-sm) border border-(--ds-border)"
                :style="{ background: `var(${token})` }"
              />
              <div
                v-else-if="group.kind === 'text'"
                class="flex h-11 w-full items-center justify-center rounded-(--ds-radius-sm) border border-(--ds-border) bg-(--ds-bg-base) text-base font-medium"
                :style="{ color: `var(${token})` }"
              >
                Aa 0123
              </div>
              <div
                v-else
                class="h-11 w-full rounded-(--ds-radius-sm) border-2 bg-(--ds-bg-base)"
                :style="{ borderColor: `var(${token})` }"
              />
              <code class="lab-mono truncate text-[11px] text-(--ds-text-secondary)">
                {{ token }}
              </code>
              <code
                data-lab-value
                :title="tokenValue(token)"
                class="lab-mono truncate text-[10px] text-(--ds-text-muted)"
              >
                {{ tokenValue(token) }}
              </code>
            </div>
          </div>
        </div>
      </DsSurfaceSection>

      <!-- 2 · Radius scale ------------------------------------------------- -->
      <DsSurfaceSection
        data-lab="radius"
        title="Radius scale"
        description="One box per --ds-radius-* token, rendered at its own corner."
      >
        <div class="grid grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-3">
          <div
            v-for="token in radiusTokens"
            :key="token"
            :data-lab-token="token"
            class="flex min-w-0 flex-col gap-1"
          >
            <div
              class="h-16 w-full border border-(--ds-border) bg-(--ds-bg-hover)"
              :style="{ borderRadius: `var(${token})` }"
            />
            <code class="lab-mono truncate text-[11px] text-(--ds-text-secondary)">
              {{ token }}
            </code>
            <code
              data-lab-value
              :title="tokenValue(token)"
              class="lab-mono truncate text-[10px] text-(--ds-text-muted)"
            >
              {{ tokenValue(token) }}
            </code>
          </div>
        </div>
      </DsSurfaceSection>

      <!-- 3 · Shadow scale ------------------------------------------------- -->
      <DsSurfaceSection
        data-lab="shadow"
        title="Shadow scale"
        description="One elevated card per --ds-shadow-* token, on the base ground."
      >
        <div
          class="grid grid-cols-[repeat(auto-fill,minmax(180px,1fr))] gap-6 rounded-(--ds-radius-sm) bg-(--ds-bg-base) p-6"
        >
          <div
            v-for="token in shadowTokens"
            :key="token"
            :data-lab-token="token"
            class="flex min-w-0 flex-col gap-2"
          >
            <div
              class="h-16 w-full rounded-(--ds-radius-md) bg-(--ds-bg-elevated)"
              :style="{ boxShadow: `var(${token})` }"
            />
            <code class="lab-mono truncate text-[11px] text-(--ds-text-secondary)">
              {{ token }}
            </code>
            <code
              data-lab-value
              :title="tokenValue(token)"
              class="lab-mono truncate text-[10px] text-(--ds-text-muted)"
            >
              {{ tokenValue(token) }}
            </code>
          </div>
        </div>
      </DsSurfaceSection>

      <!-- 4 · Chrome dimensions -------------------------------------------- -->
      <DsSurfaceSection
        data-lab="chrome"
        title="Chrome dimensions"
        description="Each bar is drawn at the token's real height — the density axis, visible. Bare lengths are readouts."
      >
        <div class="flex flex-col gap-2">
          <div
            v-for="token in chromeBarTokens"
            :key="token"
            :data-lab-token="token"
            class="flex items-center gap-3"
          >
            <code class="lab-mono w-40 shrink-0 text-[11px] text-(--ds-text-secondary)">
              {{ token }}
            </code>
            <div
              class="min-w-0 flex-1 rounded-(--ds-radius-xs) border border-(--ds-accent)/40 bg-(--ds-accent)/15"
              :style="{ height: `var(${token})` }"
            />
            <code
              data-lab-value
              :title="tokenValue(token)"
              class="lab-mono w-16 shrink-0 text-right text-[10px] text-(--ds-text-muted)"
            >
              {{ tokenValue(token) }}
            </code>
          </div>

          <div
            v-for="token in chromeScalarTokens"
            :key="token"
            :data-lab-token="token"
            class="flex items-center gap-3"
          >
            <code class="lab-mono w-40 shrink-0 text-[11px] text-(--ds-text-secondary)">
              {{ token }}
            </code>
            <div class="min-w-0 flex-1 border-t border-dashed border-(--ds-border)" />
            <code
              data-lab-value
              :title="tokenValue(token)"
              class="lab-mono w-16 shrink-0 text-right text-[10px] text-(--ds-text-muted)"
            >
              {{ tokenValue(token) }}
            </code>
          </div>
        </div>
      </DsSurfaceSection>

      <!-- 5 · Motion ------------------------------------------------------- -->
      <DsSurfaceSection
        data-lab="motion"
        title="Motion"
        description="Each button re-runs a width transition driven by that token, so the curve is visible."
      >
        <div class="flex flex-col gap-3">
          <div
            v-for="token in motionTokens"
            :key="token"
            :data-lab-token="token"
            class="flex items-center gap-3"
          >
            <code class="lab-mono w-40 shrink-0 text-[11px] text-(--ds-text-secondary)">
              {{ token }}
            </code>
            <div
              class="h-6 min-w-0 flex-1 overflow-hidden rounded-(--ds-radius-xs) border border-(--ds-border) bg-(--ds-bg-base)"
            >
              <div
                data-lab-motion-bar
                class="lab-motion-bar h-full bg-(--ds-accent)"
                :style="{
                  '--lab-motion': `var(${token})`,
                  width: motionWide[token] ? '100%' : '12%',
                }"
              />
            </div>
            <DsButton
              intent="neutral"
              size="xs"
              data-lab-motion-trigger
              @click="retriggerMotion(token)"
            >
              Run
            </DsButton>
            <code
              data-lab-value
              :title="tokenValue(token)"
              class="lab-mono w-44 shrink-0 truncate text-[10px] text-(--ds-text-muted)"
            >
              {{ tokenValue(token) }}
            </code>
          </div>
        </div>
      </DsSurfaceSection>

      <!-- 6 · Vault hue ---------------------------------------------------- -->
      <DsSurfaceSection
        data-lab="vault-hue"
        title="Vault hue"
        description="Four sample hues through --ds-vault-color; offline is its own flat token."
      >
        <div class="grid grid-cols-[repeat(auto-fill,minmax(140px,1fr))] gap-3">
          <div
            v-for="vault in vaultSamples"
            :key="vault.id"
            :data-lab-token="`vault-${vault.id}`"
            :data-lab-hue="vault.hue"
            class="flex min-w-0 flex-col gap-1"
          >
            <div
              class="h-14 w-full rounded-(--ds-radius-sm) border border-(--ds-border)"
              :style="{
                '--ds-vault-hue': vault.hue,
                '--ds-vault-color':
                  'oklch(var(--ds-vault-lightness) var(--ds-vault-chroma) var(--ds-vault-hue))',
                background: 'var(--ds-vault-color)',
              }"
            />
            <code class="lab-mono truncate text-[11px] text-(--ds-text-secondary)">
              {{ vault.id }} · hue {{ vault.hue }}
            </code>
          </div>

          <!-- Offline: its own contract token, NOT the hue slot desaturated.
             The outer hook keeps the synthetic `vault-<id>` id the other
             swatches use; the swatch itself carries the real token name, so
             the token sweep covers it too. -->
          <div data-lab-token="vault-offline" class="flex min-w-0 flex-col gap-1">
            <div
              data-lab-token="--ds-vault-offline"
              class="h-14 w-full rounded-(--ds-radius-sm) border border-(--ds-border)"
              :style="{ background: 'var(--ds-vault-offline)' }"
            />
            <code class="lab-mono truncate text-[11px] text-(--ds-text-secondary)">
              offline · flat
            </code>
          </div>
        </div>

        <div class="flex flex-wrap gap-x-4 gap-y-1">
          <code
            v-for="token in hueTokens"
            :key="token"
            :data-lab-token="token"
            class="lab-mono text-[10px] text-(--ds-text-muted)"
          >
            {{ token }} =
            <span data-lab-value>{{ tokenValue(token) }}</span>
          </code>
        </div>
      </DsSurfaceSection>

      <!-- 7 · Components --------------------------------------------------- -->
      <DsSurfaceSection
        data-lab="components"
        title="Components"
        description="The D* set, composed only through its public props and slots."
      >
        <div data-lab-component="DsButton" class="flex flex-col gap-2">
          <p class="text-xs font-medium text-(--ds-text-secondary)">DsButton — intents</p>
          <div class="flex flex-wrap items-center gap-2">
            <DsButton v-for="intent in buttonIntents" :key="intent" :intent="intent">
              {{ intent }}
            </DsButton>
            <DsButton intent="primary" disabled>disabled</DsButton>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <DsButton v-for="size in controlSizes" :key="size" intent="neutral" :size="size">
              size {{ size }}
            </DsButton>
            <DsIconButton icon="i-lucide-plus" ariaLabel="Add" intent="neutral" />
            <DsIconButton icon="i-lucide-trash-2" ariaLabel="Delete" intent="danger" />
          </div>
        </div>

        <div data-lab-component="DsBadge" class="flex flex-col gap-2">
          <p class="text-xs font-medium text-(--ds-text-secondary)">
            DsBadge / DsStatusDot / DsKbd
          </p>
          <div class="flex flex-wrap items-center gap-2">
            <DsBadge v-for="status in statuses" :key="status" :status="status" />
          </div>
          <div class="flex flex-wrap items-center gap-3" data-lab-component="DsStatusDot">
            <span v-for="status in statuses" :key="status" class="flex items-center gap-1.5">
              <DsStatusDot :status="status" />
              <span class="text-xs text-(--ds-text-muted)">{{ status }}</span>
            </span>
            <DsStatusDot status="info" pulse aria-label="live" />
          </div>
          <div class="flex flex-wrap items-center gap-1" data-lab-component="DsKbd">
            <DsKbd value="meta" />
            <span class="text-xs text-(--ds-text-muted)">+</span>
            <DsKbd>K</DsKbd>
          </div>
        </div>

        <div data-lab-component="DsInput" class="flex flex-wrap items-center gap-3">
          <div class="w-56">
            <DsInput v-model="inputValue" placeholder="Filter…" />
          </div>
          <div class="w-48" data-lab-component="DsSelect">
            <DsSelect v-model="selectValue" :items="selectItems" />
          </div>
          <DsFilterChip
            data-lab-component="DsFilterChip"
            :selected="chipSelected"
            @click="chipSelected = !chipSelected"
          >
            cross-vault
          </DsFilterChip>
        </div>

        <div class="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
          <DsCard data-lab-component="DsCard" title="Flat card" description="tier=flat (default)">
            <p class="text-xs text-(--ds-text-muted)">Grouped content lives here.</p>
          </DsCard>
          <DsCard tier="raised" title="Raised card" description="tier=raised">
            <p class="text-xs text-(--ds-text-muted)">One nesting step up from flat.</p>
          </DsCard>
          <DsSurface data-lab-component="DsSurface" tier="headline" class="p-4">
            <p class="text-sm font-medium text-(--ds-text-primary)">Headline surface</p>
            <p class="text-xs text-(--ds-text-muted)">tier=headline — one per screen.</p>
          </DsSurface>
        </div>

        <div data-lab-component="DsStatTile" class="grid grid-cols-3 gap-3">
          <DsStatTile label="Vaults" :value="4" />
          <DsStatTile label="Items" :value="9092" hint="across all vaults" />
          <DsStatTile label="Offline" :value="1" hint="archive" />
        </div>

        <div data-lab-component="DsListRow">
          <DsRowList aria-label="Vault list">
            <DsListRow
              v-for="row in tableRows"
              :key="row.vault"
              :title="row.vault"
              :subtitle="`${row.items} items`"
              :status="row.state === 'offline' ? 'neutral' : 'success'"
              :meta="row.state"
              interactive
            />
          </DsRowList>
        </div>

        <div data-lab-component="DsTable">
          <DsTable :data="tableRows" :columns="tableColumns" striped caption="Registered vaults" />
        </div>

        <div data-lab-component="DsToolbar">
          <DsToolbar>
            <template #leading>
              <span class="text-xs font-medium text-(--ds-text-primary)">Browse</span>
            </template>
            <DsInput placeholder="Search…" />
            <template #trailing>
              <DsButton intent="primary" size="xs">Scan</DsButton>
            </template>
          </DsToolbar>
        </div>

        <div data-lab-component="DsEmptyState">
          <DsEmptyState
            icon="i-lucide-inbox"
            title="Nothing in scope."
            description="Pick a vault, or widen the scope set."
          />
        </div>
      </DsSurfaceSection>
    </div>
  </DsPage>
</template>

<style scoped>
.lab-mono {
  font-family: var(--ds-font-mono);
}

/* The titlebar rows: `lab-titlebar.html`'s `.vrow` — a titled card whose
   bottom edge is the specimen itself, at real size, light above dark. The
   dark half paints its own ground because a `.dark` subtree re-seeds the
   tokens but nothing sets a background on a bare wrapper. */
.lab-titlebar-row {
  border: 1px solid var(--ds-border-subtle);
  border-radius: var(--ds-radius-surface);
  background: var(--ds-bg-elevated);
}

/* NOT `overflow: hidden` on the row, deliberately: the search flyout and the
   layout menu drop BELOW their bar, and a clipping card would hide the very
   thing the specimen exists to show. Only the last bar clips, so the card
   still ends in rounded corners. */
.lab-titlebar-row > :last-child {
  overflow: hidden;
  border-end-start-radius: var(--ds-radius-surface);
  border-end-end-radius: var(--ds-radius-surface);
}

.lab-titlebar-row .dark {
  background: var(--ds-bg-panel);
}

/* The motion specimen: the bar's transition timing IS the token under test.
   `--lab-motion` is set per-row inline to `var(--ds-motion-*)`, so the whole
   `<duration> <easing>` pair rides through unchanged. */
.lab-motion-bar {
  transition: width var(--lab-motion);
}
</style>
