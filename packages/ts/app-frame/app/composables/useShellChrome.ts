/**
 * The shell chrome gates — which shape the frame's five regions take.
 *
 * # Why the regions are gated at all
 *
 * Every product renders `layouts/default.vue`, so a sidebar that becomes a
 * source list becomes one in all of them. The macOS revamp puts the
 * regions behind six gates a host sets in its app config
 * (`appConfig.shell.chrome`), and every default reproduces the ungated
 * rendering, so a product that declares nothing is unchanged.
 *
 * This is the same opt-in idiom as `useExperienceStripEnabled`, one level
 * wider: the strip decides what occupies ONE region, and these decide the shape
 * of five.
 *
 * # The six gates and their vocabulary
 *
 * The words come from the direction study —
 *
 * one prop per direction — so a picked direction is spelled here exactly as it
 * was spelled on the contact sheet it was picked from.
 *
 * | gate | default | the other value |
 * |---|---|---|
 * | `titlebar` | `stacked` — the OS title row above our command deck | `merged` — one row, traffic lights inset |
 * | `sidebar` | `rail` — the experience axis alone | `source-list` — a macOS source list in the `secondary` pane |
 * | `aux` | `dock` — the context dock's folder tabs | `inspector` — the same panels under a segmented control |
 * | `statusbar` | `full` — the bar across the window's foot | `quiet` — the readouts move to the titlebar's trailing end; `off` — no readouts at all |
 * | `stage` | `flat` — the stage flush to the window | `inset` — floated on the window ground |
 * | `material` | `false` — opaque chrome | `true` — the `--ds-material-*` grounds |
 *
 * `statusbar` carries three levels rather than two because a quiet window and a
 * silent one are different windows. A quiet window still reports its module
 * count and still offers ⌘K, from the titlebar's trailing end; an `off` window
 * reports neither anywhere.
 *
 * # Read once
 *
 * `appConfig` is settled before the first render and nothing can change it
 * short of a rebuild, so the layout reads these once at setup, exactly where it
 * reads the strip's own opt-in. The `ComputedRef` is for call-site symmetry
 * with the strip, not because anything re-evaluates. A page that needs to hide
 * chrome at runtime claims it through `useShellChromeOverride` instead.
 *
 * # An unknown value falls back rather than reaching the DOM
 *
 * A host typo (`sidebar: 'sourcelist'`) resolves to the default, so a gate can
 * only ever hold one of its declared values. Without this the layout would
 * stamp the typo into a data attribute, no CSS would match, and the product
 * would render a shape nobody chose.
 */
import { computed, onMounted, onUnmounted, ref, type ComputedRef, type Ref } from 'vue'

/**
 * The OS title row above the command deck, or one row with the traffic lights in it.
 *
 * @experimental
 */
export type ShellTitlebarChrome = 'stacked' | 'merged'
/**
 * The experience axis alone, or a source list beside it.
 *
 * @experimental
 */
export type ShellSidebarChrome = 'rail' | 'source-list'
/**
 * The trailing pane's header: folder tabs, or a segmented control.
 *
 * @experimental
 */
export type ShellAuxChrome = 'dock' | 'inspector'
/**
 * How loudly the window reports itself: a bar, a titlebar cluster, nothing.
 *
 * @experimental
 */
export type ShellStatusbarChrome = 'full' | 'quiet' | 'off'
/**
 * The centre stage flush to the chrome, or floated on the window ground.
 *
 * @experimental
 */
export type ShellStageChrome = 'flat' | 'inset'

/**
 * The values `appConfig.shell.chrome.titlebar` takes. Any other value counts as
 * not set.
 *
 * @experimental
 */
export const SHELL_TITLEBAR_CHROME: readonly ShellTitlebarChrome[] = ['stacked', 'merged']
/**
 * The values `appConfig.shell.chrome.sidebar` takes. Any other value counts as
 * not set.
 *
 * @experimental
 */
export const SHELL_SIDEBAR_CHROME: readonly ShellSidebarChrome[] = ['rail', 'source-list']
/**
 * The values `appConfig.shell.chrome.aux` takes. Any other value counts as not
 * set.
 *
 * @experimental
 */
export const SHELL_AUX_CHROME: readonly ShellAuxChrome[] = ['dock', 'inspector']
/**
 * The values `appConfig.shell.chrome.statusbar` takes. Any other value counts
 * as not set.
 *
 * @experimental
 */
export const SHELL_STATUSBAR_CHROME: readonly ShellStatusbarChrome[] = ['full', 'quiet', 'off']
/**
 * The values `appConfig.shell.chrome.stage` takes. Any other value counts as
 * not set.
 *
 * @experimental
 */
export const SHELL_STAGE_CHROME: readonly ShellStageChrome[] = ['flat', 'inset']

/**
 * The window regions a host can switch on or off. `identity`, `status`,
 * `activity` and `settings` are the one-experience readouts; `subFunctions` is
 * the stage's sub-function tab row, `layoutControl` the title bar's layout
 * control and `scopeDots` the dots beside the path and the search ghost; the
 * rest are title bar regions.
 *
 * @experimental
 */
export type ShellRegion =
  | 'leading'
  | 'identity'
  | 'path'
  | 'strip'
  | 'status'
  | 'activity'
  | 'settings'
  | 'subFunctions'
  | 'layoutControl'
  | 'scopeDots'
  | 'browse'
  | 'vaultChooser'

/**
 * `workbench` keeps the vault switcher, the context path, the experience strip,
 * sub-function tabs, layout control, scope dots, the Browse column and the
 * vault chooser, and none of the one-experience readouts. `single-experience`
 * shows the product's name and mark, then the health pill, the activity
 * indicator and a settings button, and turns off sub-function tabs, layout
 * control, scope dots, the Browse column and the vault chooser. Its status bar
 * defaults to off unless the product declares one. The preset leaves
 * `titlebar` to each product.
 *
 * @experimental
 */
export interface ShellProfile {
  preset?: 'workbench' | 'single-experience'
  /** Per-region overrides on top of the preset. */
  regions?: Partial<Record<ShellRegion, boolean>>
}

/**
 * Today's rendering, field by field. Every one of these is the shape the frame
 * had before the gates existed, so a host that declares nothing changes
 * nothing.
 *
 * @experimental
 */
export const SHELL_CHROME_DEFAULTS: Required<ShellChromeConfig> = {
  titlebar: 'stacked',
  sidebar: 'rail',
  aux: 'dock',
  statusbar: 'full',
  stage: 'flat',
  material: false,
}

type ShellPreset = NonNullable<ShellProfile['preset']>

/**
 * The values `appConfig.shell.chrome.profile.preset` takes. Any other value
 * falls back to `workbench`.
 *
 * @experimental
 */
export const SHELL_PROFILE_PRESETS: readonly ShellPreset[] = ['workbench', 'single-experience']

/** What each preset turns on and off, and the status bar it defaults to. */
const PRESETS: Record<
  ShellPreset,
  { regions: Record<ShellRegion, boolean>; statusbar: ShellStatusbarChrome }
> = {
  workbench: {
    regions: {
      leading: true,
      identity: false,
      path: true,
      strip: true,
      status: false,
      activity: false,
      settings: false,
      subFunctions: true,
      layoutControl: true,
      scopeDots: true,
      browse: true,
      vaultChooser: true,
    },
    statusbar: SHELL_CHROME_DEFAULTS.statusbar,
  },
  'single-experience': {
    regions: {
      leading: false,
      identity: true,
      path: false,
      strip: false,
      status: true,
      activity: true,
      settings: true,
      subFunctions: false,
      layoutControl: false,
      scopeDots: false,
      browse: false,
      vaultChooser: false,
    },
    statusbar: 'off',
  },
}

/** An unknown preset falls back to `workbench`. */
function presetOf(profile: ShellProfile | undefined) {
  return PRESETS[pick(profile?.preset, SHELL_PROFILE_PRESETS, 'workbench')]
}

/**
 * What a host may put in `appConfig.shell.chrome`: the six gates plus the window-region profile.
 *
 * @experimental
 */
export type ShellChromeDeclared = ShellChromeConfig & { profile?: ShellProfile }

/**
 * The six gates a host may put in `appConfig.shell.chrome`. Every field is optional.
 *
 * @experimental
 */
export interface ShellChromeConfig {
  titlebar?: ShellTitlebarChrome
  sidebar?: ShellSidebarChrome
  aux?: ShellAuxChrome
  statusbar?: ShellStatusbarChrome
  stage?: ShellStageChrome
  material?: boolean
}

interface ShellChromeAppConfig {
  shell?: {
    chrome?: ShellChromeDeclared
  }
}

function pick<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return allowed.includes(value as T) ? (value as T) : fallback
}

function flag(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback
}

/**
 * A declared config merged over the defaults, field by field.
 *
 * Exported so the layout's behaviour is testable without a Nuxt app: the
 * composable below is this function plus one `useAppConfig()` read.
 *
 * @experimental
 */
export function resolveShellChrome(
  declared: ShellChromeDeclared | undefined,
): Required<ShellChromeConfig> {
  const d = SHELL_CHROME_DEFAULTS
  const statusbarDefault = presetOf(declared?.profile).statusbar
  return {
    titlebar: pick(declared?.titlebar, SHELL_TITLEBAR_CHROME, d.titlebar),
    sidebar: pick(declared?.sidebar, SHELL_SIDEBAR_CHROME, d.sidebar),
    aux: pick(declared?.aux, SHELL_AUX_CHROME, d.aux),
    statusbar: pick(declared?.statusbar, SHELL_STATUSBAR_CHROME, statusbarDefault),
    stage: pick(declared?.stage, SHELL_STAGE_CHROME, d.stage),
    material: flag(declared?.material, d.material),
  }
}

/**
 * A declared profile resolved to one boolean per window region. An unknown preset
 * falls back to `workbench`; a non-boolean region override is ignored.
 *
 * @experimental
 */
export function resolveShellRegions(
  declared: ShellProfile | undefined,
): Record<ShellRegion, boolean> {
  const base = presetOf(declared).regions
  const out = { ...base }
  for (const key of Object.keys(base) as ShellRegion[]) {
    out[key] = flag(declared?.regions?.[key], base[key])
  }
  return out
}

/**
 * This host's window regions, from `appConfig.shell.chrome.profile`.
 *
 * @experimental
 */
export function useShellRegions(): ComputedRef<Record<ShellRegion, boolean>> {
  return computed(() =>
    resolveShellRegions((useAppConfig() as ShellChromeAppConfig).shell?.chrome?.profile),
  )
}

/**
 * This host's chrome, every field resolved.
 *
 * @experimental
 */
export function useShellChrome(): ComputedRef<Required<ShellChromeConfig>> {
  return computed(() => resolveShellChrome((useAppConfig() as ShellChromeAppConfig).shell?.chrome))
}

/**
 * Is this window the frontmost one?
 *
 * A macOS source list paints its selection in the accent while the window is
 * active and in plain grey while it is not, and no CSS selector
 * reports window activation — `:focus-within` answers a different question,
 * because a sidebar row stays selected while the stage holds focus.
 *
 * `enabled` is the gate's own flag, constant for the life of the layout: a
 * product that never asks for a source list wires no listener and reads a
 * permanent `true`.
 *
 * @experimental
 */
export function useWindowActive(enabled: boolean): Ref<boolean> {
  const active = ref(true)
  if (!enabled) return active

  const read = () => {
    active.value = document.hasFocus()
  }
  onMounted(() => {
    read()
    window.addEventListener('focus', read)
    window.addEventListener('blur', read)
  })
  onUnmounted(() => {
    window.removeEventListener('focus', read)
    window.removeEventListener('blur', read)
  })
  return active
}
