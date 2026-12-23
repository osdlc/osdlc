/**
 * Icons for the plain-DOM chrome the editor engine draws itself — a slash
 * menu row, a transclusion's kind badge — named by the `i-lucide-*` token the
 * caller passes to `renderIcon`.
 *
 * The token is a CLASS, and nothing in the stack writes a rule for it on its
 * own. Tailwind generates no `i-lucide-*` utility: `@nuxt/ui` ships no iconify
 * plugin. `@nuxt/icon` does inject a mask rule per icon it renders, but under
 * a class of its own spelling — it resolves `i-lucide-store` to `lucide:store`
 * first, so a `<UIcon>` mounts `:where(.i-lucide\:store)` and leaves the
 * dash-spelled class untouched. A span carrying one of these tokens therefore
 * draws only where the HOST has mounted its rule.
 */

/** The token shape: every icon in this system comes from lucide. */
const LUCIDE_TOKEN = /^i-lucide-[a-z0-9-]+$/

/**
 * Element for an icon token, shaped for the engine's `renderIcon` hook: a
 * decorative inline span carrying the class. `null` for anything that is not
 * a lucide token (or outside a DOM), so callers fall back rather than ship a
 * span nothing could paint even in principle.
 *
 * @experimental
 */
export function mdRenderIcon(name: string): HTMLElement | null {
  if (!LUCIDE_TOKEN.test(name) || typeof document === 'undefined') return null
  const el = document.createElement('span')
  el.className = name
  el.setAttribute('aria-hidden', 'true')
  return el
}
