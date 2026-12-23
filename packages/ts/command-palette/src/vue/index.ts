/**
 * The headless Vue 3 layer over `@osdlc/command-palette`: state, ARIA attributes and listeners.
 * Markup and styling are the caller's.
 */
export {
  useCommandPalette,
  type CommandPalette,
  type UseCommandPaletteOptions,
} from './useCommandPalette.ts'
export { usePaletteShortcuts, type UsePaletteShortcutsOptions } from './usePaletteShortcuts.ts'
export { createPaletteContributions, type PaletteContributions } from './contributions.ts'
