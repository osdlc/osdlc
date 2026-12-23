/**
 * useAppearance — the appearance engine for @osdlc/ui apps
 * (mock refs `m7-appearance.html`, `m8-chrome.html`).
 *
 * Twelve orthogonal axes of runtime appearance state:
 *
 *   mode       light | dark | system      — delegated to `useDsTheme()`
 *   theme      default | graphite | contrast | flat | mono | <registered>
 *   flatColor  hi | lo                    — sub-axis of the `flat` theme only
 *   density    comfy | cozy | compact | trim
 *   radius     sharp | soft | round | crisp
 *   shadow     flat | soft | deep
 *   rail       flat | washed | chassis    — the scope rail's treatment
 *   contrast   aa | standard
 *   path       crumb | chips | fused
 *   icons      outline | <registered>     — over the icon-rendering registry
 *   panels     auto | <pane indicator id> — the collapsed-panel default
 *   paneRadius square | round             — rounded pane/panel corners
 *
 * Eleven of them are stamped onto `<html>` as data attributes — `data-theme`,
 * `data-flat`, `data-density`, `data-radius`, `data-shadow`, `data-rail`,
 * `data-contrast`, `data-path`, `data-icons`, `data-panels`, `data-pane-radius`
 * — which the preset blocks in app/assets/css/tokens.css (or, for
 * `data-pane-radius`, a host layout outside this package — see
 * {@link DsPaneRadius}) key their overrides on. This is the real-code
 * equivalent of the mock's `applyUI()`, moved from classes on `.desktop` to
 * attributes on the document element.
 *
 * `path`, `icons` and `panels` are the axes whose consumer is a COMPONENT
 * rather than a token block. The titlebar's context path reads `path` and
 * re-stamps the resolved value on its own root, so a lab can render all three
 * treatments side by side while the document root still carries the user's
 * choice — same subtree-vs-root shape as the theme matrix. `panels` is handed
 * to `@osdlc/panes-vue` as the USER layer of its indicator precedence chain, and
 * is an opaque id for the same reason `theme` is: the styles are a registry the
 * package here knows nothing about. `icons` selects an entry in the
 * icon-rendering catalogue below.
 *
 * DEFAULTS ARE EXPRESSED BY ABSENCE. Each value in {@link DS_APPEARANCE_DEFAULTS}
 * REMOVES its attribute rather than setting it, exactly as the mock leaves the
 * default un-classed and exactly as tokens.css states them on the bare
 * `:root`. A `[data-density="cozy"]` block would never match anything, so
 * stamping the default value would silently break every default.
 * `data-flat` is the one exception to "default = absence": it mirrors the
 * mock's `fm-hi`/`fm-lo`, which are BOTH explicit classes and BOTH gated on
 * `theme === 'flat'` — so it is present-with-a-value while Flat is active and
 * absent for every other theme, whatever `flatColor` remembers.
 *
 * A PRODUCT DEFAULT IS NOT ABSENCE. `setAppearanceDefaults()` lets a product
 * ship on a different value of five of these axes; that value is still stamped,
 * because absence means the bare `:root` block and nothing else. What the
 * product default changes is where an axis LANDS when nothing is stored and
 * where `reset()` goes back to.
 *
 * MODE IS NOT A THEME. Light/dark stays owned by `@nuxtjs/color-mode` through
 * `useDsTheme()`, i.e. the `.dark` CLASS on `<html>`. This composable never
 * writes `data-theme="dark"`; which-theme and which-colour-mode are two
 * orthogonal axes that multiply (`.dark[data-theme="mono"]`, …).
 *
 * Components never call this — they consume `--ds-*` tokens, which IS their
 * appearance support. This is for app chrome (settings panes, quick
 * controls) and for the host's root setup.
 *
 * @experimental
 */

import {
  computed,
  effectScope,
  watch,
  type ComputedRef,
  type Ref,
  type WritableComputedRef,
} from 'vue'
import { useState } from '#imports'
import { readWithLegacy, STORAGE_PREFIX } from '../utils/legacyStorage'
import { useDsTheme, type DsThemePreference } from './useDsTheme'

/** The themes this package ships. Apps register more (see {@link DsAppearanceApi.registerTheme}). */
export type DsThemeBuiltIn = 'default' | 'graphite' | 'contrast' | 'flat' | 'mono'

/**
 * A theme id. Built-ins autocomplete; any registered id is equally valid —
 * themes are data (extension contract §2b.5), so the type must not be a
 * closed enum the way the other axes are.
 */
export type DsThemeId = DsThemeBuiltIn | (string & {})

/** Sub-axis of the Flat theme: high-colour or low-colour. Inert under any other theme. */
export type DsFlatColor = 'hi' | 'lo'

/**
 * Chrome density. Drives titlebar height, spacing, control heights and the
 * two type sizes (`--ds-density-font`, `--ds-density-caption`).
 *
 * `trim` is the odd one out: it takes `cozy`'s chrome unchanged and moves only
 * the type, to 13px body over an 11px caption. It exists so a product can have
 * the smaller type scale without also asking every other product to.
 */
export type DsDensity = 'comfy' | 'cozy' | 'compact' | 'trim'

/**
 * Corner-radius step, over the six chrome radii only.
 *
 * `crisp` is the 6 / 10 / 12 px triple: 6 for controls and groups, 10 for
 * surfaces and tiles, 12 for the window.
 */
export type DsRadius = 'sharp' | 'soft' | 'round' | 'crisp'

/**
 * Rounded pane corners, as its own axis rather than a value on {@link DsRadius}.
 * `square` (default) leaves the pane surface's `--pane-radius` token unset, so
 * its package default (0) stands; `round` bridges it to `--ds-radius-surface`
 * in the host layout, so panes still follow whichever chrome radius step the
 * `radius` axis has picked. Kept off `data-radius` on purpose: the pane
 * surface is not one of that axis's six chrome-radius tokens, and this lets
 * corner rounding on panes be toggled independently of the whole chrome's
 * radius.
 */
export type DsPaneRadius = 'square' | 'round'

/** Elevation step. */
export type DsShadow = 'flat' | 'soft' | 'deep'

/**
 * The scope rail's treatment — the leftmost scope/vault column only, scoped
 * by the frame onto `[data-pane='scope']`.
 *
 * `flat` is the default and today's rendering: the rail shares the window's
 * own chrome. `washed` tints the rail's ground with the active theme's accent
 * (ink untouched). `chassis` gives the rail a dark, accent-cast identity in
 * BOTH color modes — the Slack / VS Code activity-bar family — with a derived
 * light ink ladder in light mode; scope cards keep the window's own card
 * grounds and ink, so they lift off the chassis.
 *
 * Every treatment is derived in tokens.css from the theme's own seeds
 * (accent, ink, panel), so registered themes get all three values for free.
 */
export type DsRail = 'flat' | 'washed' | 'chassis'

/**
 * Text-contrast step, and the only axis that re-points TIER-1 colour seeds.
 *
 * `aa` is the DEFAULT: `--ds-text-muted` / `--ds-text-label` / `--ds-text-dim`
 * (and the text-safe status inks) clear 4.5:1 against each theme's own
 * worst-case surface, moving OKLCH lightness only so the tier ladder keeps
 * its shape.
 *
 * `standard` is the design mocks verbatim — which were never contrast-audited
 * and put the three quiet tiers below WCAG AA everywhere except High Contrast
 * (all three tiers pass) and Mono dark (muted and label pass, 5.17:1). It
 * never lowers anything: under High Contrast the axis is a no-op.
 */
export type DsContrast = 'aa' | 'standard'

/**
 * Titlebar context-path treatment.
 *
 * `crumb` is the default and the M8 shipping look: no boxes, text weight
 * carries the hierarchy, and the scope segment absorbs the scope dots at zero
 * extra width. `chips` is the M4–M7 boxed look — which `lab-titlebar.html`
 * records as a CSS class collision rather than a decision, and which is kept
 * here only because the study kept it selectable. `fused` is the macOS
 * path-control reading: one hairline-bordered strip with internal dividers.
 */
export type DsPathStyle = 'crumb' | 'chips' | 'fused'

/**
 * Icon-rendering id. Open, like {@link DsThemeId} and for the same reason —
 * renderings are a registry, not an enum (see {@link DsIconRendering}).
 */
export type DsIconStyle = 'outline' | (string & {})

/**
 * Collapsed-panel default, as an OPAQUE id.
 *
 * `@osdlc/panes-vue` owns what these ids mean (`spine` / `tab` / `peek` / `rail`
 * ship, and an app registers more), and this package deliberately does not
 * import it — a token layer must not depend on a pane primitive. What lives
 * here is the USER layer of that package's precedence chain: per-pane user
 * override → **user setting** → per-pane app config → group app config →
 * package default (`resolvePaneIndicatorStyle` in `@osdlc/panes-vue`).
 *
 * `'auto'` is the default and means *no user choice*, which is not the same as
 * choosing the package default: it lets whatever the app configured stand. The
 * frame's own layout pins `tab` on both side panes, so `auto` renders `tab`
 * while an explicit `spine` overrides it — the precedence chain doing its job,
 * measurable as a 21px strip becoming a 13px one.
 */
export type DsPanelIndicator = 'auto' | (string & {})

/** Colour-mode preference. */
export type DsAppearanceMode = DsThemePreference

/** The persisted axes. `mode` is absent by design — colour-mode owns it. */
export interface DsAppearanceState {
  theme: DsThemeId
  flatColor: DsFlatColor
  density: DsDensity
  radius: DsRadius
  shadow: DsShadow
  rail: DsRail
  contrast: DsContrast
  path: DsPathStyle
  icons: DsIconStyle
  panels: DsPanelIndicator
  paneRadius: DsPaneRadius
}

/** The attributes {@link applyAppearance} owns on `<html>`. */
export type DsAppearanceAttribute =
  | 'data-theme'
  | 'data-flat'
  | 'data-density'
  | 'data-radius'
  | 'data-shadow'
  | 'data-rail'
  | 'data-contrast'
  | 'data-path'
  | 'data-icons'
  | 'data-panels'
  | 'data-pane-radius'

/**
 * A registrable theme. The CSS is the registrant's business — this is the
 * catalogue entry a settings UI enumerates plus the id that reaches
 * `data-theme`.
 */
export interface DsThemeDefinition {
  /** Value stamped into `data-theme` (and the id persisted). */
  id: DsThemeId
  /** Human label for a picker row. */
  label: string
  /** One-line description for a picker row. */
  description?: string
}

/**
 * A registrable icon rendering — the catalogue a Settings surface enumerates,
 * and the id that reaches `data-icons`.
 *
 * The mock's Icons pane offers three renderings of one geometry: outline
 * strokes, solid fills, duotone soft-fill-plus-stroke, redrawn from the same
 * 24×24 source. Only OUTLINE ships. Every icon in this system is an Iconify
 * mask (`i-lucide-*` resolves to a `mask-image` data URI painted with
 * `background-color`), and a mask carries no stroke and no fill for CSS to
 * re-point — the mock could restyle because it inlined the SVG and re-emitted
 * it on every change. Solid and duotone therefore need a custom Iconify
 * transform or a collection that ships all three variants, neither of which
 * exists here yet.
 *
 * So the catalogue carries `available`: the two parked renderings stay as
 * entries that say why. A registrant that HAS the transform registers over the
 * id with `available: true` and the control lights up with no edit here — the
 * same registry contract themes have.
 */
export interface DsIconRendering {
  /** Value stamped into `data-icons` (and the id persisted). */
  id: DsIconStyle
  /** Human label for a picker row. */
  label: string
  /** One-line description for a picker row. */
  description?: string
  /**
   * Whether this rendering can actually be selected. `false` keeps the entry
   * in the catalogue and out of reach: {@link DsAppearanceApi.setIcons}, `set()`
   * and the `icons` ref refuse it.
   */
  available: boolean
  /** Why it is unavailable. Shown to the user on an unavailable entry. */
  unavailableNote?: string
}

/**
 * The swappable persistence seam (extension contract §2b.4). A host
 * implements this against whatever it has — a Tauri store, sdf config, an
 * in-memory map for tests — and installs it with
 * {@link setAppearanceStore}. The composable only ever calls `get`/`set`.
 */
export interface DsAppearanceStore {
  /** Return the state saved under `key`, or `null` if none/unreadable. Partials are merged over defaults. */
  get(key: string): Partial<DsAppearanceState> | null
  /**
   * Persist `state` under `key`, replacing any prior value. `state` is a
   * PARTIAL: it holds only the axes the person chose, and an empty object
   * means they chose nothing (after `reset()`, say). Store it as given; do not
   * read a field off it expecting every axis to be there, and do not merge it
   * over the prior value, or an axis the person let go of (and every axis,
   * after `reset()`) would stay saved.
   */
  set(key: string, state: Partial<DsAppearanceState>): void
}

/** The factory defaults. Every one of them is the ATTRIBUTE-ABSENT case (except `flatColor`, see the header). */
export const DS_APPEARANCE_DEFAULTS: Readonly<DsAppearanceState> = Object.freeze({
  theme: 'default',
  flatColor: 'hi',
  density: 'cozy',
  radius: 'soft',
  shadow: 'soft',
  rail: 'flat',
  contrast: 'aa',
  path: 'crumb',
  icons: 'outline',
  panels: 'auto',
  paneRadius: 'square',
})

/**
 * The axes a PRODUCT may declare a default for. Deliberately a subset: these
 * five are look, and a look is a property of the product. `contrast` is an
 * accessibility choice, `path`, `icons` and `panels` are chrome preferences,
 * and `flatColor` is a sub-axis of one theme — none of them is a product's to
 * pre-decide for the person using it.
 */
export type DsAppearanceProductAxis = 'theme' | 'density' | 'radius' | 'shadow' | 'rail'

/** What a product may declare. See {@link setAppearanceDefaults}. */
export type DsAppearanceDefaults = Partial<Pick<DsAppearanceState, DsAppearanceProductAxis>>

/**
 * The first-party themes, in picker order. New themes are appended so no
 * existing card moves. Registered through the public API like any other.
 */
export const BUILT_IN_THEMES: readonly DsThemeDefinition[] = Object.freeze([
  {
    id: 'default',
    label: 'Default',
    description:
      'The default — neutral zinc grays, a cobalt accent and a sunken dark stage. It sets no data-theme.',
  },
  {
    id: 'graphite',
    label: 'Graphite',
    description: 'Desaturated pro-tool grays, muted accent, quieter chrome.',
  },
  {
    id: 'contrast',
    label: 'High contrast',
    description: 'Hard borders, no shadows, maximum text contrast.',
  },
  {
    id: 'flat',
    label: 'Stylish flat',
    description: 'No gradients, no shadows — color does the talking.',
  },
  {
    id: 'mono',
    label: 'Mono',
    description:
      'Flat white/black — one surface color, hairline separations; vault dots are the only color.',
  },
])

/**
 * `BUILT_IN_THEMES`' ids, narrowed back to `DsThemeBuiltIn`.
 *
 * `DsThemeDefinition.id` is the wider `DsThemeId` (themes are data, per its own
 * doc comment), so a bare `.map((t) => t.id)` would widen every id to that.
 * Every entry above is in fact a `DsThemeBuiltIn` literal, which is the
 * invariant this cast states — a consumer that needs a roster of just the
 * built-in ids (e.g. token-contrast-check.ts) can rely on it instead of
 * hand-keeping a parallel list.
 */
export const BUILT_IN_THEME_IDS: readonly DsThemeBuiltIn[] = BUILT_IN_THEMES.map(
  (t) => t.id as DsThemeBuiltIn,
)

/** The icon renderings this package ships, in picker order. Registered through the public API. */
const BUILT_IN_ICON_RENDERINGS: readonly DsIconRendering[] = Object.freeze([
  {
    id: 'outline',
    label: 'Outline',
    description: 'Stroked geometry — the Lucide set the shell renders today.',
    available: true,
  },
  {
    id: 'solid',
    label: 'Solid',
    description: 'Filled shapes with the same silhouette.',
    available: false,
    unavailableNote:
      'Needs a collection that ships solid variants of the same geometry, or a custom Iconify transform: icons render as CSS masks, which carry no fill for a stylesheet to re-point.',
  },
  {
    id: 'duotone',
    label: 'Duotone',
    description: 'A soft 16% fill under the stroke.',
    available: false,
    unavailableNote:
      'Same reason as Solid — a mask is one channel, so the fill-plus-stroke pairing cannot be expressed without re-emitting the SVG.',
  },
])

const FLAT_COLORS: readonly DsFlatColor[] = ['hi', 'lo']
/**
 * The density axis's values, in picker order.
 *
 * Exported for the same reason as `BUILT_IN_THEME_IDS`: a roster that needs
 * every density (the lab's matrix, the specs that drive it) derives it here
 * instead of hand-keeping a parallel list that goes stale the next time the
 * axis gains a value.
 */
export const DS_DENSITIES: readonly DsDensity[] = ['comfy', 'cozy', 'compact', 'trim']
const RADII: readonly DsRadius[] = ['sharp', 'soft', 'round', 'crisp']
const PANE_RADII: readonly DsPaneRadius[] = ['square', 'round']
const SHADOWS: readonly DsShadow[] = ['flat', 'soft', 'deep']
const RAILS: readonly DsRail[] = ['flat', 'washed', 'chassis']
const CONTRASTS: readonly DsContrast[] = ['aa', 'standard']
const PATH_STYLES: readonly DsPathStyle[] = ['crumb', 'chips', 'fused']

/** Shared-state keys (same `useState` shape as `useDsOs`, so any caller sees one appearance). */
const STATE_KEY = 'ds-appearance'
const THEMES_KEY = 'ds-appearance-themes'
const THEMES_SEEDED_KEY = 'ds-appearance-themes-seeded'
const ICONS_KEY = 'ds-appearance-icon-renderings'
const ICONS_SEEDED_KEY = 'ds-appearance-icon-renderings-seeded'

/** Default storage key handed to the store. Hosts can scope it per profile/window. */
export const DS_APPEARANCE_STORAGE_KEY = 'appearance'

/** Default namespace for the localStorage-backed store. */
const DEFAULT_PREFIX = STORAGE_PREFIX

/**
 * The default {@link DsAppearanceStore}: JSON in `localStorage`, namespaced by
 * `prefix`. Every access is guarded for SSR, prerender and absent storage, and
 * every failure (no window, quota, malformed JSON) degrades to a no-op /
 * `null` rather than throwing.
 */
export function createLocalStorageAppearanceStore(prefix = DEFAULT_PREFIX): DsAppearanceStore {
  const storage = (): Storage | null => {
    try {
      return typeof window !== 'undefined' ? window.localStorage : null
    } catch {
      // Accessing `localStorage` can throw in locked-down environments.
      return null
    }
  }
  return {
    get(key) {
      const s = storage()
      if (!s) return null
      try {
        const raw = readWithLegacy(s, prefix, key)
        if (!raw) return null
        const parsed: unknown = JSON.parse(raw)
        return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Partial<DsAppearanceState>)
          : null
      } catch {
        return null
      }
    },
    set(key, state) {
      const s = storage()
      if (!s) return
      try {
        s.setItem(prefix + key, JSON.stringify(state))
      } catch {
        // Quota exceeded / serialization failure — drop the write silently.
      }
    },
  }
}

// Module-scope because the store is a host-level decision made once, before
// first paint, and must be readable from the `useState` initializer (which
// runs outside any component scope). Hosts install it from a client plugin,
// so a server render only ever sees the default store.
let activeStore: DsAppearanceStore = createLocalStorageAppearanceStore()
let activeStorageKey = DS_APPEARANCE_STORAGE_KEY

// The defaults every axis falls back to. Module-scope for the same reason the
// store is: it is a host-level decision made once, before first paint, and the
// `useState` initializer reads it from outside any component scope.
let activeDefaults: DsAppearanceState = { ...DS_APPEARANCE_DEFAULTS }

// The live state ref, once `useAppearance()` has hydrated it. `useState`'s
// initializer runs ONCE per key, so this handle is the only way a store
// installed afterwards can reach state that is already there.
let hydratedState: Ref<DsAppearanceState> | null = null

/**
 * Install a host-supplied persistence backend (extension contract §2b.4).
 * Call from a client plugin BEFORE the first `useAppearance()` — anything
 * already hydrated is re-read from the new store so a late install still
 * takes effect.
 */
export function setAppearanceStore(
  store: DsAppearanceStore,
  key: string = DS_APPEARANCE_STORAGE_KEY,
): void {
  activeStore = store
  activeStorageKey = key
  // Nothing hydrated yet means the initializer below is still ahead of us and
  // will read this store on its own. Otherwise re-read now — including the
  // empty case, which lands on the defaults rather than stranding the previous
  // store's values under a backend that never held them.
  if (hydratedState) hydratedState.value = hydrate()
}

/**
 * Declare the PRODUCT's appearance defaults — the second seam a host has here,
 * shaped exactly like {@link setAppearanceStore} and installed the same way,
 * from a client plugin before the first `useAppearance()`.
 *
 * A product says what it should look like out of the box; it does not say what
 * the person using it has to look at. So the order is package constant <
 * product default < the person's saved choice, and `reset()` lands on the
 * product's default rather than the package's — "Default" in a settings pane
 * means "what this product ships as", which is the only reading that is true
 * for both the product and the package.
 *
 * Values are coerced like any untrusted input: an axis the product spells
 * wrong falls back to the package constant rather than to nothing.
 *
 * Anything already hydrated is re-read, so a late install still takes effect —
 * the same guarantee the store seam gives, and for the same reason.
 */
export function setAppearanceDefaults(defaults: DsAppearanceDefaults | null | undefined): void {
  activeDefaults = normalizeAppearance({ ...DS_APPEARANCE_DEFAULTS, ...defaults })
  if (hydratedState) hydratedState.value = hydrate()
}

/** The defaults in force: the package constants with the product's over them. */
export function appearanceDefaults(): Readonly<DsAppearanceState> {
  return activeDefaults
}

/**
 * The axes the person has chosen, and nothing else: what the store holds. An
 * axis in the store is read back as a saved choice and outranks the product
 * default, so an axis the person never set must stay out of it, or the product
 * could never move that default under them again. Tracked explicitly rather
 * than diffed against the defaults, because a choice that happens to equal a
 * default is still a choice and must survive that default moving.
 *
 * A choice is an edit: a setter or `set()` that moves an axis. Picking the
 * value already showing changes nothing and records nothing, as before this
 * was tracked, so the person stays on the product default for that axis.
 *
 * A blob written before this was tracked names every axis, and is read back
 * as a choice on each of them. Nothing here can tell those apart from real
 * choices; `reset()` clears it.
 */
let chosen: Partial<DsAppearanceState> = {}

/** The axes of an untrusted partial whose values survive normalization unchanged. */
function validAxes(
  input: Partial<DsAppearanceState> | null | undefined,
): Partial<DsAppearanceState> {
  if (!input) return {}
  const normalized = normalizeAppearance(input)
  const valid: Record<string, unknown> = {}
  for (const key of Object.keys(normalized) as (keyof DsAppearanceState)[]) {
    if (key in input && input[key] === normalized[key]) valid[key] = normalized[key]
  }
  return valid as Partial<DsAppearanceState>
}

/** Read the active store: the person's choices, and the state they land on. */
function hydrate(): DsAppearanceState {
  const saved = activeStore.get(activeStorageKey)
  chosen = validAxes(saved)
  return normalizeAppearance(saved, activeDefaults)
}

/** Narrow an unknown to one of `allowed`, else `fallback`. */
function coerce<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback
}

/**
 * Merge an untrusted partial (persisted JSON) over a set of defaults. The
 * closed axes are validated against their enums; `theme` accepts any non-empty
 * string, because a persisted app theme may not have registered yet at
 * hydration time and must not be discarded for that.
 *
 * `defaults` is the fallback each axis lands on. It is the package constant
 * unless a product declared its own ({@link setAppearanceDefaults}), which is
 * what makes a product default outrank the package's and a person's saved
 * choice outrank both.
 */
export function normalizeAppearance(
  input: Partial<DsAppearanceState> | null | undefined,
  defaults: Readonly<DsAppearanceState> = DS_APPEARANCE_DEFAULTS,
): DsAppearanceState {
  return {
    theme:
      typeof input?.theme === 'string' && input.theme.length > 0 ? input.theme : defaults.theme,
    flatColor: coerce(input?.flatColor, FLAT_COLORS, defaults.flatColor),
    density: coerce(input?.density, DS_DENSITIES, defaults.density),
    radius: coerce(input?.radius, RADII, defaults.radius),
    shadow: coerce(input?.shadow, SHADOWS, defaults.shadow),
    rail: coerce(input?.rail, RAILS, defaults.rail),
    contrast: coerce(input?.contrast, CONTRASTS, defaults.contrast),
    path: coerce(input?.path, PATH_STYLES, defaults.path),
    // Open axes, validated like `theme`: a persisted id whose registrant has
    // not loaded yet must survive hydration.
    icons:
      typeof input?.icons === 'string' && input.icons.length > 0 ? input.icons : defaults.icons,
    panels:
      typeof input?.panels === 'string' && input.panels.length > 0 ? input.panels : defaults.panels,
    paneRadius: coerce(input?.paneRadius, PANE_RADII, defaults.paneRadius),
  }
}

/**
 * The attribute projection of appearance state — pure, DOM-free, and the
 * single place the default-is-absence rule lives. `null` means REMOVE the
 * attribute.
 *
 * It compares against the PACKAGE constants, never against a product's
 * defaults ({@link setAppearanceDefaults}), and that is load-bearing: absence
 * means the bare `:root` block in tokens.css, which is the package constant and
 * nothing else. A product defaulting to `density: 'trim'` needs
 * `data-density='trim'` actually stamped, or `[data-density='trim']` never
 * matches and the product renders at Cozy.
 */
export function appearanceAttributes(
  state: DsAppearanceState,
): Record<DsAppearanceAttribute, string | null> {
  return {
    'data-theme': state.theme === DS_APPEARANCE_DEFAULTS.theme ? null : state.theme,
    // Gated on the theme, not on the value: `flatColor` keeps its value while
    // another theme is active, but neither hi nor lo is stamped.
    'data-flat': state.theme === 'flat' ? state.flatColor : null,
    'data-density': state.density === DS_APPEARANCE_DEFAULTS.density ? null : state.density,
    'data-radius': state.radius === DS_APPEARANCE_DEFAULTS.radius ? null : state.radius,
    'data-shadow': state.shadow === DS_APPEARANCE_DEFAULTS.shadow ? null : state.shadow,
    'data-rail': state.rail === DS_APPEARANCE_DEFAULTS.rail ? null : state.rail,
    'data-contrast': state.contrast === DS_APPEARANCE_DEFAULTS.contrast ? null : state.contrast,
    'data-path': state.path === DS_APPEARANCE_DEFAULTS.path ? null : state.path,
    'data-icons': state.icons === DS_APPEARANCE_DEFAULTS.icons ? null : state.icons,
    // `auto` is the absent case here, and it is absence in the strong sense:
    // no attribute AND no user layer handed to the pane group.
    'data-panels': state.panels === DS_APPEARANCE_DEFAULTS.panels ? null : state.panels,
    'data-pane-radius':
      state.paneRadius === DS_APPEARANCE_DEFAULTS.paneRadius ? null : state.paneRadius,
  }
}

/**
 * Stamp appearance onto an element (`<html>` by default) — the mock's
 * `applyUI()`. Guarded for SSR/prerender; safe to call with no DOM.
 */
export function applyAppearance(state: DsAppearanceState, root?: Element | null): void {
  const el = root ?? (typeof document === 'undefined' ? null : document.documentElement)
  if (!el) return
  for (const [attribute, value] of Object.entries(appearanceAttributes(state))) {
    if (value === null) el.removeAttribute(attribute)
    else el.setAttribute(attribute, value)
  }
}

/** What {@link useAppearance} returns. */
export interface DsAppearanceApi {
  /** Colour-mode preference — a two-way proxy onto `useDsTheme().preference`. */
  mode: WritableComputedRef<DsAppearanceMode>
  /** What colour mode is actually applied right now ('system' resolved). */
  resolvedMode: ComputedRef<'light' | 'dark'>
  /** `resolvedMode === 'dark'`. */
  isDark: ComputedRef<boolean>
  theme: WritableComputedRef<DsThemeId>
  flatColor: WritableComputedRef<DsFlatColor>
  density: WritableComputedRef<DsDensity>
  radius: WritableComputedRef<DsRadius>
  shadow: WritableComputedRef<DsShadow>
  rail: WritableComputedRef<DsRail>
  contrast: WritableComputedRef<DsContrast>
  path: WritableComputedRef<DsPathStyle>
  icons: WritableComputedRef<DsIconStyle>
  panels: WritableComputedRef<DsPanelIndicator>
  paneRadius: WritableComputedRef<DsPaneRadius>
  /**
   * The resolved state, read-only (write through the setters): every axis,
   * the person's choices over the defaults in force. Not what is persisted;
   * the store holds only the axes the person chose.
   */
  state: ComputedRef<DsAppearanceState>
  /** The attributes currently stamped on `<html>`; `null` = absent. */
  attributes: ComputedRef<Record<DsAppearanceAttribute, string | null>>
  /** The registered theme catalogue, in registration order. */
  themes: ComputedRef<readonly DsThemeDefinition[]>
  /** The registered icon-rendering catalogue, in registration order. */
  iconRenderings: ComputedRef<readonly DsIconRendering[]>
  setMode(value: DsAppearanceMode): void
  setTheme(value: DsThemeId): void
  setFlatColor(value: DsFlatColor): void
  setDensity(value: DsDensity): void
  setRadius(value: DsRadius): void
  setShadow(value: DsShadow): void
  setRail(value: DsRail): void
  setContrast(value: DsContrast): void
  setPath(value: DsPathStyle): void
  /**
   * Select an icon rendering. Refuses an id that is not registered or whose
   * entry is `available: false`, so a Settings surface never has to guard the
   * call itself. `set()` and the `icons` ref keep the same rule.
   * Returns whether the change was accepted.
   */
  setIcons(value: DsIconStyle): boolean
  setPanels(value: DsPanelIndicator): void
  setPaneRadius(value: DsPaneRadius): void
  /** Bulk update; unknown/invalid values keep the current ones. Only the axes it changes count as the person's choice. */
  set(patch: Partial<DsAppearanceState>): void
  /** This window's state and which of its axes are the person's choices, for another window to {@link adopt}. */
  snapshot(): DsAppearanceSnapshot
  /**
   * Take another window's {@link snapshot} as this window's own: its state and
   * its choices. Records no choice of its own, so a window that receives a
   * reset stores what the sender stored rather than pinning the old values.
   * Invalid axes keep the current value, as in `set()`.
   */
  adopt(snapshot: DsAppearanceSnapshot): void
  /**
   * Back to the defaults in force — the package constants
   * ({@link DS_APPEARANCE_DEFAULTS}) with the product's own over them
   * ({@link setAppearanceDefaults}). The store is left naming no axis, so a
   * later product default still applies. Leaves colour mode alone.
   */
  reset(): void
  /**
   * Register (or replace, by id) a theme. The catalogue is what a settings UI
   * enumerates; the id is what reaches `data-theme`. Supplying the CSS for
   * `[data-theme="<id>"]` is the registrant's job.
   */
  registerTheme(definition: DsThemeDefinition): void
  /** Remove a theme from the catalogue. If it is active, appearance falls back to the default theme. */
  unregisterTheme(id: DsThemeId): void
  /**
   * Register (or replace, by id) an icon rendering — the same contract
   * {@link DsAppearanceApi.registerTheme} has. Registering over a built-in id
   * with `available: true` is how a host that ships the missing artwork turns
   * Solid or Duotone on without an edit here.
   */
  registerIconRendering(rendering: DsIconRendering): void
  /** Remove an icon rendering. If it is active, appearance falls back to Outline. */
  unregisterIconRendering(id: DsIconStyle): void
}

/** What one window sends another so both show, and store, the same appearance. */
export interface DsAppearanceSnapshot {
  state: DsAppearanceState
  chosen: Partial<DsAppearanceState>
}

// One app-lifetime effect scope for the stamp + persist watchers, so N callers
// of useAppearance() do not stack N duplicate watchers and so a watcher
// created inside a component does not die with that component.
let effectsInstalled = false

export function useAppearance(): DsAppearanceApi {
  // Hydrate from the store on first construction. The store is guarded, so
  // this is a no-op returning defaults under SSR/prerender.
  let initialized = false
  const state = useState<DsAppearanceState>(STATE_KEY, () => {
    initialized = true
    return hydrate()
  })
  // After a server render the state arrives in the payload and the initializer
  // does not run in the browser, so the first call there reads the store. The
  // server never sees the store or the defaults a client plugin installs. Markup
  // the server drew from this state (a settings pane's selected card) can then
  // mismatch on hydration, so render such controls in the browser only.
  const fromPayload = import.meta.client && !initialized && hydratedState === null
  hydratedState = state
  if (fromPayload) state.value = hydrate()

  const themeList = useState<DsThemeDefinition[]>(THEMES_KEY, () => [])
  const themesSeeded = useState<boolean>(THEMES_SEEDED_KEY, () => false)

  function registerTheme(definition: DsThemeDefinition): void {
    const next = themeList.value.filter((t) => t.id !== definition.id)
    next.push({ ...definition })
    themeList.value = next
  }

  function unregisterTheme(id: DsThemeId): void {
    themeList.value = themeList.value.filter((t) => t.id !== id)
    if (state.value.theme === id) {
      delete chosen.theme
      state.value = { ...state.value, theme: activeDefaults.theme }
    }
  }

  // The first-party themes go through the SAME public API a third party
  // uses (extension contract §2b.1) — if they could not, the surface would be
  // wrong. Seeded once per app via a state flag, not by pre-filling the list.
  if (!themesSeeded.value) {
    themesSeeded.value = true
    for (const definition of BUILT_IN_THEMES) registerTheme(definition)
  }

  const iconList = useState<DsIconRendering[]>(ICONS_KEY, () => [])
  const iconsSeeded = useState<boolean>(ICONS_SEEDED_KEY, () => false)

  function registerIconRendering(rendering: DsIconRendering): void {
    const next = iconList.value.filter((r) => r.id !== rendering.id)
    next.push({ ...rendering })
    iconList.value = next
  }

  function unregisterIconRendering(id: DsIconStyle): void {
    iconList.value = iconList.value.filter((r) => r.id !== id)
    if (state.value.icons === id) {
      delete chosen.icons
      state.value = { ...state.value, icons: activeDefaults.icons }
    }
  }

  // Same seeding shape as the themes: the three first-party entries go through
  // the public registration API, so a host replacing one is doing exactly what
  // this package does.
  if (!iconsSeeded.value) {
    iconsSeeded.value = true
    for (const rendering of BUILT_IN_ICON_RENDERINGS) registerIconRendering(rendering)
  }

  const colorMode = useDsTheme()

  const mode = computed<DsAppearanceMode>({
    get: () => colorMode.preference.value,
    set: (value) => {
      colorMode.preference.value = value
    },
  })

  /** Build a two-way proxy onto one axis of the shared state object. */
  function axis<K extends keyof DsAppearanceState>(
    key: K,
  ): WritableComputedRef<DsAppearanceState[K]> {
    return computed<DsAppearanceState[K]>({
      get: () => state.value[key],
      set: (value) => {
        if (state.value[key] === value) return
        chosen = { ...chosen, [key]: value }
        state.value = { ...state.value, [key]: value }
      },
    })
  }

  const theme = axis('theme')
  const flatColor = axis('flatColor')
  const density = axis('density')
  const radius = axis('radius')
  const shadow = axis('shadow')
  const rail = axis('rail')
  const contrast = axis('contrast')
  const path = axis('path')
  /** Whether a rendering is registered and available, the rule `setIcons` states. */
  const canUseIcons = (id: DsIconStyle) =>
    iconList.value.find((r) => r.id === id)?.available === true
  const iconAxis = axis('icons')
  const icons = computed<DsIconStyle>({
    get: () => iconAxis.value,
    set: (value) => {
      if (canUseIcons(value)) iconAxis.value = value
    },
  })
  const panels = axis('panels')
  const paneRadius = axis('paneRadius')

  if (import.meta.client && !effectsInstalled) {
    effectsInstalled = true
    // Detached scope: these two effects live as long as the app, whichever
    // component (or plugin) happened to call useAppearance() first.
    effectScope(true).run(() => {
      // Immediate, like `useDsOs` — appearance is stamped before first paint.
      watch(state, (value) => applyAppearance(value), { immediate: true, deep: true })
      // NOT immediate: the first value is the hydrated baseline, not an edit.
      // Only the axes the person chose are written; see `chosen`.
      watch(state, () => activeStore.set(activeStorageKey, { ...chosen }), { deep: true })
    })
  }

  return {
    mode,
    resolvedMode: colorMode.resolvedTheme,
    isDark: colorMode.isDark,
    theme,
    flatColor,
    density,
    radius,
    shadow,
    rail,
    contrast,
    path,
    icons,
    panels,
    paneRadius,
    state: computed(() => state.value),
    attributes: computed(() => appearanceAttributes(state.value)),
    themes: computed(() => themeList.value),
    iconRenderings: computed(() => iconList.value),
    setMode: (value) => {
      mode.value = value
    },
    setTheme: (value) => {
      theme.value = value
    },
    setFlatColor: (value) => {
      flatColor.value = value
    },
    setDensity: (value) => {
      density.value = value
    },
    setRadius: (value) => {
      radius.value = value
    },
    setShadow: (value) => {
      shadow.value = value
    },
    setRail: (value) => {
      rail.value = value
    },
    setContrast: (value) => {
      contrast.value = value
    },
    setPath: (value) => {
      path.value = value
    },
    setIcons: (value) => {
      if (!canUseIcons(value)) return false
      icons.value = value
      return true
    },
    setPanels: (value) => {
      panels.value = value
    },
    setPaneRadius: (value) => {
      paneRadius.value = value
    },
    set: (patch) => {
      // Invalid axes are dropped, so they keep the current value rather than
      // falling to the default behind the store's back. Of the rest, only the
      // axes that change are choices: an axis that was already showing is not
      // an edit (the same rule the single-axis setters follow).
      const valid = validAxes(patch)
      if (valid.icons !== undefined && !canUseIcons(valid.icons)) delete valid.icons
      const next = { ...state.value, ...valid }
      const changed: Partial<DsAppearanceState> = {}
      for (const key of Object.keys(valid) as (keyof DsAppearanceState)[]) {
        if (next[key] !== state.value[key]) Object.assign(changed, { [key]: next[key] })
      }
      chosen = { ...chosen, ...changed }
      state.value = next
    },
    reset: () => {
      chosen = {}
      state.value = { ...activeDefaults }
    },
    snapshot: () => ({ state: state.value, chosen: { ...chosen } }),
    adopt: (snapshot) => {
      // A payload with no state (an older build, a malformed message) changes
      // nothing; adopting it would store no choices and wipe the person's.
      if (!snapshot?.state) return
      chosen = validAxes(snapshot.chosen)
      state.value = { ...state.value, ...validAxes(snapshot.state) }
    },
    registerTheme,
    unregisterTheme,
    registerIconRendering,
    unregisterIconRendering,
  }
}
