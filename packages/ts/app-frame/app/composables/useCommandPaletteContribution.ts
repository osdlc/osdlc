/**
 * What an experience adds to the shell's ⌘K palette while it is mounted.
 *
 * The registry itself (types, claim store, row resolver, async sources) lives
 * in `@osdlc/ui` (`utils/paletteContribution`) and knows nothing of windows.
 * This file is the window adapter: it keys the claims by shell window id, so a
 * focused window never sees the workbench's contribution even when both are
 * resolved in one realm, and re-exports the core under the names the frame and
 * its experiences already use.
 */
import type { ComputedRef, MaybeRefOrGetter } from 'vue'
import {
  contributePaletteIn,
  paletteContributionFor,
  resetPaletteContributions,
  usePaletteContributionFor,
  type CommandPaletteContribution,
} from '@osdlc/ui/app/utils/paletteContribution'

import { useShellWindow } from './useShellWindow'

export {
  contributedItemKey,
  createPaletteSourceRunner,
  resolvePaletteContribution,
  sourceItemKey,
  type CommandPaletteContribution,
  type PaletteGroup,
  type PaletteItem,
  type PaletteLead,
  type PaletteSearchContext,
  type PaletteSource,
  type PaletteSourceRun,
  type PaletteSourceRunner,
  type PaletteToken,
  type ResolvedPalette,
  type ResolvedPaletteRow,
} from '@osdlc/ui/app/utils/paletteContribution'

/**
 * The contribution one window shows: its most recent non-empty claim.
 *
 * @experimental
 */
export const commandPaletteContributionFor = paletteContributionFor

/**
 * The Nuxt-free core of {@link contributeCommandPalette}: claim for `windowId`.
 *
 * @experimental
 */
export const contributeCommandPaletteIn = contributePaletteIn

/**
 * Empty every window's claims. Test-only, mirroring `resetWindowCommands`.
 *
 * @experimental
 */
export const resetCommandPaletteContributions = resetPaletteContributions

/**
 * Write side, for an experience: contribute to THIS window's palette while mounted.
 *
 * @experimental
 */
export function contributeCommandPalette(
  source: MaybeRefOrGetter<CommandPaletteContribution | null | undefined>,
): () => void {
  return contributePaletteIn(useShellWindow().value.id, source)
}

/**
 * Read side, for `ShellPalette`: this window's contribution, or `null`.
 *
 * @experimental
 */
export function useCommandPaletteContribution(): ComputedRef<CommandPaletteContribution | null> {
  const ctx = useShellWindow()
  return usePaletteContributionFor(() => ctx.value.id)
}
