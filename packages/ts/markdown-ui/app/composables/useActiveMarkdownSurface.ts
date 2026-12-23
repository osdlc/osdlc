/**
 * The most recently focused (or mounted) `MdSurface`, for host chrome that
 * targets "the" surface — an outline pane, a command palette entry. The
 * surface registers itself on mount and focus-in, and on unmount clears the
 * entry if it is still the active one.
 */

import { type ShallowRef, shallowRef } from 'vue'
import type { MdSurfaceApi } from '../utils/mdTypes'

const active: ShallowRef<MdSurfaceApi | null> = shallowRef(null)

/** @experimental */
export function useActiveMarkdownSurface(): ShallowRef<MdSurfaceApi | null> {
  return active
}

/** @experimental */
export function setActiveMarkdownSurface(api: MdSurfaceApi | null): void {
  active.value = api
}
