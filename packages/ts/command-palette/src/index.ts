/**
 * The behaviour of a command palette, in plain TypeScript with no framework and no DOM of its
 * own. The Vue layer over it is `@osdlc/command-palette/vue`.
 */
export type { PaletteGroup, PaletteItem, PaletteModifiers, PaletteScope } from './types.ts'
export { filterGroups, type PaletteFilter, type PaletteRanker } from './filter.ts'
export { settleActive, stepActive, topHit } from './movement.ts'
export { activeScopeKey, scopeForPrefix, stepScope, type TypedInput } from './scopes.ts'
export { RESULT_COUNT_DELAY_MS, resultCountText } from './resultCount.ts'
export {
  isComposingKey,
  isTextField,
  isUnmodified,
  modifiersOf,
  type ModifierState,
  type TargetLike,
} from './keys.ts'
export { matchChord, type ChordEvent, type ChordPlatform } from './chord.ts'
export {
  matchShortcut,
  stateAfterShortcut,
  type PaletteShortcut,
  type PaletteState,
  type ShortcutEvent,
} from './shortcuts.ts'
export {
  createSourceRunner,
  sourceItemKey,
  type PaletteSearchContext,
  type PaletteSearchResult,
  type PaletteSource,
  type PaletteSourceRunner,
} from './sources.ts'
export { createClaimRegistry, type Claim, type ClaimRegistry } from './registry.ts'
export { createRecents, type Recents, type RecentsOptions, type RecentsStorage } from './recents.ts'
