/**
 * Chrome tint — the one channel through which a mode can colour the shell.
 *
 * The focus stereotype asks for "the chrome carries the item's hue" while a
 * scope item is focused. Two things need to agree on that hue: the band, which
 * renders it, and the layout, which paints the shell's own edge with it — and
 * they are in different components with no parent/child relationship. This is
 * that channel, and it is the ONLY one: nothing else in the frame reaches into
 * the layout's chrome.
 *
 * It is a *tint*, not "the focused vault". The frame stores a hue and a flag,
 * never a domain object, so a host that tints its chrome for some other reason
 * (a recording mode, a connected environment) uses the same seam.
 *
 * Values are the token contract's, not colours: `hue` is the bare OKLCH hue
 * angle that `--ds-vault-hue` takes, so the chroma/lightness stops stay the
 * theme's and the tint follows every theme and both colour modes for free.
 *
 * A tint published with NO hue takes the identity hue already in scope, which
 * is how a PRODUCT wears its own: the product declares `--ds-hue` once at its
 * root and publishes `{ reach: 'window' }`. See `@osdlc/ui`
 * design-system.md §2g.
 */
import type { CSSProperties } from 'vue'

/**
 * The tint a page or window puts on the shell chrome: which hue, and how far it
 * reaches. Set it through {@link useChromeTint}; `null` there is no tint.
 *
 * @experimental
 */
export interface ChromeTint {
  /**
   * A bare OKLCH hue angle (0–360) for `--ds-vault-hue`. Omit it to tint with
   * whatever identity hue is already in scope — the product's `--ds-hue`, or
   * the token default when the product declares none.
   */
  hue?: number | string
  /**
   * How far the tint reaches.
   *
   * - `stack` (the default) — the pane stack's edge only. This is what the
   *   in-window focus band publishes: focus is a temporary mode INSIDE the
   *   workbench, and the band above the panes is its own announcement, so the
   *   titlebar keeps saying what the window is rather than what mode it is in.
   * - `window` — the titlebar too. A focused WINDOW is not in a mode, it IS the
   *   item, permanently and with no way out, so the identity belongs in the
   *   window's own chrome.
   */
  reach?: 'stack' | 'window'
}

/**
 * The active chrome tint, or `null` for untinted (the normal state).
 *
 * @experimental
 */
export function useChromeTint() {
  return useState<ChromeTint | null>('shell.chrome.tint', () => null)
}

/**
 * The tint's style declaration.
 *
 * `--ds-vault-color` is restated next to the hue for the same reason
 * `scopeItemHueStyle` restates it: a `var()`-composed custom property resolves
 * where it is DECLARED, so an element that sets only `--ds-vault-hue` keeps
 * painting the hue declared at `:root`. This is the convention the token
 * contract documents.
 *
 * @experimental
 */
export function chromeTintStyle(tint: ChromeTint | null): CSSProperties | undefined {
  if (tint === null) return undefined
  const style: Record<string, string> = {
    '--ds-vault-color':
      'oklch(var(--ds-vault-lightness) var(--ds-vault-chroma) var(--ds-vault-hue))',
  }
  if (tint.hue !== undefined) style['--ds-vault-hue'] = String(tint.hue)
  return style as CSSProperties
}

/**
 * Does this tint reach the window's own chrome (the titlebar)?
 *
 * @experimental
 */
export function chromeTintReachesWindow(tint: ChromeTint | null): boolean {
  return tint !== null && tint.reach === 'window'
}
