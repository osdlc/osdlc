/**
 * The most recently focused (or mounted) `MdSurface`, for host chrome that
 * targets "the" surface — an outline pane, a command palette entry. The
 * surface registers itself on mount and focus-in, and on unmount clears the
 * entry if it is still the active one.
 */

import { type ShallowRef, shallowRef } from 'vue'
import type { MdSurfaceApi } from '../utils/mdTypes'

const active: ShallowRef<MdSurfaceApi | null> = shallowRef(null)

/**
 * The `MdSurface` that was last focused or mounted, as an {@link MdSurfaceApi}
 * ref. Use it in host chrome outside the surface, such as an outline pane or a
 * command palette entry. There is one ref for the whole app. It is `null`
 * before the first surface mounts and after the active one unmounts, even when
 * another is still on the page.
 *
 * @experimental
 */
export function useActiveMarkdownSurface(): ShallowRef<MdSurfaceApi | null> {
  return active
}

/**
 * Make `api` the surface that {@link useActiveMarkdownSurface} returns, or
 * clear it with `null`. `MdSurface` calls this on mount, focus and unmount, so
 * a host needs it only for a surface of its own that should count as active.
 * Set it in `onMounted`, never during server rendering, where the ref is shared
 * by every request. Clear it on unmount if it still holds your surface.
 *
 * @experimental
 */
export function setActiveMarkdownSurface(api: MdSurfaceApi | null): void {
  active.value = api
}
