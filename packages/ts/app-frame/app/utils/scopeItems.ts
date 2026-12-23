/**
 * Helpers shared by the scope-item pane and its mini-rail.
 *
 * Both surfaces paint from ONE colour decision — `--ds-vault-color` on the
 * item's own element — so a card, a tile, a dot and any app-supplied slot
 * content inside them all resolve the same stop with no prop drilling.
 */
import type { CSSProperties } from 'vue'
import { isScopeItemAvailable, type ScopeItem } from '../composables/useScopeSelection'

/**
 * The scope-item hue ladder: 24 stops 15° apart, on the fixed-chroma,
 * fixed-lightness OKLCH ramp the token contract owns (`--ds-vault-chroma` /
 * `--ds-vault-lightness`). The stops are OKLCH hue angles. The phase is chosen
 * so the multi-vault mocks' own four hues land on or within a few degrees of a
 * stop (254.1→257, 150.5→152, 76.9→77, 307.5→302), so a screenshot of a real
 * shell reads like the mock's.
 *
 * The ramp is OKLCH rather than HSL because this construction — one chroma,
 * one lightness, 24 hues — is only an even ladder in a perceptually uniform
 * space. In HSL the same stops ranged 0.392–0.723 in perceptual lightness and
 * 12 of the 24 could not carry the white `--ds-vault-fg` at WCAG AA. On this
 * ramp all 24 clear it, from 5.07:1 (h=197) to 6.24:1 (h=347).
 *
 * The chroma is fixed as DECLARED, not as rendered: 11 of the 24 stops — the
 * warm arc h=62–122 and the cyan arc h=167–242 — fall outside sRGB at
 * `--ds-vault-chroma`, and the browser gamut-maps them. Contrast survives
 * (clamping darkens), but those stops are less saturated than the token says,
 * so the ladder is perceptually even across 13 of 24 and approximately even
 * across the rest. The chroma that keeps all 24 in gamut is 0.086, which was
 * rejected for washing out the identity blue.
 *
 * The lightness is load-bearing and has ~3 points of headroom: at 54.4% the
 * cyan stops drop below 4.5:1. That is why a warm stop cannot be lightened
 * toward amber — amber reads as amber at L≈62%, where white-on-fill is
 * 3.7:1. A warm hue on this ramp is a brown, and that is the cost of one
 * lightness for every stop.
 *
 * A ladder rather than `hash % 360`: on a continuous wheel two items land 3°
 * apart often enough to matter, and two hues that close are one colour at a
 * 7px dot. 15° is the point where a column of cards still reads as distinct
 * colours.
 *
 * The cost of quantising is that colours REPEAT: two items can hash to the
 * same stop, and with a handful of them that is not rare. That is the
 * deliberate trade — the hue is a fast index, not an identity, and the label
 * under it is the identity. The alternative (deconflicting against the current
 * roster) would make an item's colour change when an unrelated item is added,
 * which breaks the one property this function exists to provide.
 *
 * @experimental
 */
export const SCOPE_ITEM_HUES: readonly number[] = Array.from(
  { length: 24 },
  (_, i) => (2 + i * 15) % 360,
)

/**
 * The stable identity colour of a scope item, as a bare OKLCH hue angle for
 * `--ds-vault-hue`.
 *
 * Derived from the item's opaque id, so it is the same in every session, on
 * every surface (card, mini-rail tile, focus band, scope dot) and in every
 * client, with nothing to persist and nothing to migrate. Roster order would
 * not survive an add; hashing a location would re-colour an item the moment it
 * moved, which is the property an id exists to keep.
 *
 * FNV-1a over the id, then an index into {@link SCOPE_ITEM_HUES}.
 * Deterministic, dependency-free, and cheap enough to call per render.
 *
 * This is the single implementation of "a stable colour for a scope item"; it
 * lives in the frame so every host can reach it rather than carry its own.
 *
 * @experimental
 */
export function scopeItemHue(id: string): number {
  let hash = 0x811c9dc5
  for (let i = 0; i < id.length; i += 1) {
    hash ^= id.charCodeAt(i)
    // `Math.imul` keeps the 32-bit multiply exact; `>>> 0` keeps it unsigned.
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return SCOPE_ITEM_HUES[hash % SCOPE_ITEM_HUES.length]!
}

/**
 * The per-item colour declaration.
 *
 * The `oklch()` is restated locally on purpose. `--ds-vault-color` is declared
 * on the bare `:root` block, so its `var()` references are substituted where it
 * is DECLARED, not where it is read — an element that only sets
 * `--ds-vault-hue` keeps painting the root's hue. Re-declaring the alias next to
 * the hue is the convention the token contract documents, and it is also what
 * makes the pane work inside a themed subtree (a settings preview, a matrix
 * cell).
 *
 * An unavailable item does not get a desaturated hue: it gets
 * `--ds-vault-offline`, a flat palette grey off the ramp entirely. That is a
 * different STATE, not a quieter version of the same one, and the ramp has no
 * stop that reads as "this is not here".
 *
 * @experimental
 */
export function scopeItemHueStyle(item: ScopeItem): CSSProperties {
  return scopeHueStyle(item.hue, isScopeItemAvailable(item))
}

/**
 * The same declaration from a bare hue, for a surface that carries one without
 * a scope item behind it — a document tab that names its own hue, say.
 *
 * Split out of {@link scopeItemHueStyle} rather than copied so the two share
 * one spelling of the `oklch()` restatement: a drifted copy would keep
 * painting the root's hue with no visible error.
 *
 * @experimental
 */
export function scopeHueStyle(hue?: string | number, available = true): CSSProperties {
  const style: Record<string, string> = {
    '--ds-vault-color': available
      ? 'oklch(var(--ds-vault-lightness) var(--ds-vault-chroma) var(--ds-vault-hue))'
      : 'var(--ds-vault-offline)',
  }
  if (hue !== undefined) style['--ds-vault-hue'] = String(hue)
  return style as CSSProperties
}

/**
 * Default tile glyph: the label's first two characters, upper-cased.
 *
 * @experimental
 */
export function scopeItemInitials(item: ScopeItem): string {
  return item.label.slice(0, 2).toUpperCase()
}

/**
 * How long a scope card or tile holds a click before it counts as a single
 * click. Desktop double-click intervals run to about 500ms; 300ms covers a
 * normal double-click without making a single click feel slow.
 *
 * @experimental
 */
export const SCOPE_DOUBLE_CLICK_MS = 300

/**
 * Tell a single click from the first half of a double-click, per item key.
 *
 * A scope card and a rail tile toggle scope on click and focus on double-click.
 * A browser double-click is click, click, dblclick, so acting on each click
 * would toggle scope out and back in before focus. Those two toggles do not
 * cancel out for a host that rebuilds an entry from its id alone: a subtree pin
 * comes back as the whole item, the item moves to the end of the scope, and
 * focus then stashes that changed scope.
 *
 * So a mouse click waits out the double-click window before it runs, and the
 * `dblclick` handler calls `cancel`. A click with `detail` 0 is a keyboard
 * press and runs at once. A click with `detail` above 1 is the second click of
 * a double-click and never runs. A double-click slower than the window still
 * runs the first click's action once, which this cannot see coming.
 *
 * Call `flush` before any other action the surface takes, and before it
 * unmounts, so a click still waiting lands first. When it ran one, wait a tick
 * before the next action, so that action reads the props the first one
 * produced. Call `cancelAll` when the state the click would act on was changed
 * from outside.
 *
 * @experimental
 */
export function createSingleClickGate(windowMs = SCOPE_DOUBLE_CLICK_MS) {
  const pending = new Map<string, { timer: ReturnType<typeof setTimeout>; run: () => void }>()

  function cancel(key: string): void {
    const entry = pending.get(key)
    if (!entry) return
    clearTimeout(entry.timer)
    pending.delete(key)
  }

  function cancelAll(): void {
    for (const { timer } of pending.values()) clearTimeout(timer)
    pending.clear()
  }

  function click(key: string, event: MouseEvent, run: () => void): void {
    if (event.detail > 1) return
    // An earlier single click, on this item or another, lands first.
    flush()
    if (event.detail === 0) {
      run()
      return
    }
    const timer = setTimeout(() => {
      pending.delete(key)
      run()
    }, windowMs)
    pending.set(key, { timer, run })
  }

  /** Run every waiting click now. True when one ran. */
  function flush(): boolean {
    const runs = [...pending.values()]
    pending.clear()
    for (const { timer, run } of runs) {
      clearTimeout(timer)
      run()
    }
    return runs.length > 0
  }

  return { click, cancel, cancelAll, flush }
}
