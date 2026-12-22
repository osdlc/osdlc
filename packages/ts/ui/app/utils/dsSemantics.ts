/**
 * dsSemantics — the single mapping from meaning to appearance for
 * @osdlc/ui (docs/guide/design-system.md §6, the canonical contract).
 *
 * Components and apps may import ONLY the names exported here; additions
 * require a spec edit first. Call sites express intent/status/tier —
 * never Nuxt UI `color`/`variant` literals, never raw palette classes.
 * All class strings route through the `--ds-*` tokens defined in
 * app/assets/css/tokens.css.
 *
 * @experimental
 */

import type { ButtonProps } from '@nuxt/ui'

// ─── Shared prop unions (design-system.md §5) ─────────────────────────

export type ActionIntent =
  | 'primary' // main affirmative action (one per view)
  | 'neutral' // bland utility action
  | 'warning' // overwrites something recoverable (amber, not red)
  | 'danger' // performs or opens confirm for a destructive op
  | 'ghost' // low-emphasis dismiss/back-out
  | 'link' // inline text affordance

export type StatusKind = 'success' | 'warning' | 'error' | 'info' | 'neutral'

export type SurfaceTier =
  | 'flat' // default section: border + surface bg, no shadow
  | 'raised' // grouped panel: elevated bg step, still no shadow
  | 'headline' // ONE per screen: gradient-framed hero surface
  | 'overlay' // floating: elevated bg + shadow (menus, dialogs, toasts)

export type DsSize = 'xs' | 'sm' | 'md' // 'sm' is the default everywhere

// ─── Buttons ──────────────────────────────────────────────────────────

/**
 * Nuxt UI `color`/`variant` pairing for each action intent. The ONLY
 * place button visuals are decided — Ds components spread the result onto
 * `UButton`, callers pass `intent`, and `color`/`variant` never appear at
 * call sites.
 */
const ACTION_BUTTON_VISUALS: Record<
  ActionIntent,
  Pick<ButtonProps, 'color' | 'variant' | 'class'>
> = {
  primary: { color: 'primary', variant: 'solid' },
  neutral: { color: 'neutral', variant: 'subtle' },
  // Text is the page ground (`--ds-bg-base`), not white. White on the dark-mode
  // amber is ~2:1. The fill is `--ds-warning-fill`, a darker amber than the
  // status colour in light mode (#8f5600), so the label reaches AA: #fafafa on
  // #8f5600 is 5.8:1 in light, and #18181b on #e0af68 is 8.9:1 in dark. A theme
  // without the token falls back to `--ds-status-warning`.
  warning: {
    color: 'warning',
    variant: 'solid',
    class:
      'bg-(--ds-warning-fill,var(--ds-status-warning)) text-(--ds-bg-base) hover:bg-(--ds-warning-fill,var(--ds-status-warning)) hover:brightness-95',
  },
  danger: { color: 'error', variant: 'solid' },
  ghost: { color: 'neutral', variant: 'ghost' },
  link: { color: 'primary', variant: 'link' },
}

/**
 * Resolve an action intent (+ optional size, default 'sm') into Nuxt UI
 * button props. `DsSize` maps 1:1 onto `UButton` size.
 */
export function actionButtonProps(intent: ActionIntent, size: DsSize = 'sm'): Partial<ButtonProps> {
  return { ...ACTION_BUTTON_VISUALS[intent], size }
}

// ─── Status ───────────────────────────────────────────────────────────

/**
 * StatusKind → Nuxt UI semantic color, for badges/dots/etc. Apps with
 * domain statuses (e.g. a VM status) map domain→StatusKind in the app,
 * not here.
 */
export const STATUS_COLORS: Record<StatusKind, string> = {
  success: 'success',
  warning: 'warning',
  error: 'error',
  info: 'info',
  neutral: 'neutral',
}

/** Default human-readable label per StatusKind. */
export const STATUS_LABELS: Record<StatusKind, string> = {
  success: 'Success',
  warning: 'Warning',
  error: 'Error',
  info: 'Info',
  neutral: 'Neutral',
}

/** Text-safe ink token per status (`--ds-status-*-ink`); neutral maps to `--ds-text-muted`. */
export const STATUS_INK: Record<StatusKind, string> = {
  success: '--ds-status-success-ink',
  warning: '--ds-status-warning-ink',
  error: '--ds-status-error-ink',
  info: '--ds-status-info-ink',
  neutral: '--ds-text-muted',
}

/** Fill token per status, for a bar fill or dot: the raw status hue, which is not text-safe. */
export const STATUS_FILL: Record<StatusKind, string> = {
  success: '--ds-status-success',
  warning: '--ds-status-warning',
  error: '--ds-status-error',
  info: '--ds-status-info',
  neutral: '--ds-text-muted',
}

/** Wash token per status, for a tinted tile behind the ink; neutral has none. */
export const STATUS_WASH: Partial<Record<StatusKind, string>> = {
  success: '--ds-status-success-wash',
  warning: '--ds-status-warning-wash',
  error: '--ds-status-error-wash',
  info: '--ds-status-info-wash',
}

/** `STATUS_INK[status]` as a ready `var(...)` string for a `:style` colour. */
export function statusInkVar(status: StatusKind): string {
  return `var(${STATUS_INK[status]})`
}

/** `STATUS_FILL[status]` as a ready `var(...)` string for a `:style` fill. */
export function statusFillVar(status: StatusKind): string {
  return `var(${STATUS_FILL[status]})`
}

// ─── Surfaces ─────────────────────────────────────────────────────────

/**
 * Canonical class string per surface tier — token-based, no palette
 * utilities. Tier discipline: design-system.md §1, principle 3.
 */
const SURFACE_CLASSES: Record<SurfaceTier, string> = {
  flat: 'rounded-(--ds-radius-md) border border-(--ds-border) bg-(--ds-bg-surface)',
  raised: 'rounded-(--ds-radius-md) border border-(--ds-border) bg-(--ds-bg-elevated)',
  headline:
    'rounded-(--ds-radius-lg) border border-(--ds-accent)/25 ' +
    'bg-(--ds-bg-surface) bg-linear-to-br from-(--ds-accent)/10 ' +
    'via-transparent to-transparent',
  overlay:
    'rounded-(--ds-radius-md) border border-(--ds-border) ' + 'bg-(--ds-bg-elevated) shadow-lg',
}

export function surfaceClasses(tier: SurfaceTier): string {
  return SURFACE_CLASSES[tier]
}

// ─── Focus ────────────────────────────────────────────────────────────

/**
 * Standard focus treatment: 2px `--ds-focus-ring-color` ring on
 * `:focus-visible` only (no ring on mouse focus). Never pair
 * `outline-none` with anything less than one of these.
 */
export const focusRing =
  'focus:outline-none focus-visible:ring-2 ' + 'focus-visible:ring-(--ds-focus-ring-color)'

/** 1px variant for dense chrome (status bars, list rows, chips). */
export const focusRingCompact =
  'focus:outline-none focus-visible:ring-1 ' + 'focus-visible:ring-(--ds-focus-ring-color)'

// Data-viz colors are not Tailwind classes, so they are not here: they are
// the `--ds-viz-*` projection (design-system.md §14a), read by canvas and SVG
// surfaces through `useVizPalette()`.
