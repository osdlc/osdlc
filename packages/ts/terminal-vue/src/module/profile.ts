/**
 * Picking the profile a spawn uses when the caller named neither a profile nor
 * a command. terminal-host refuses such a request (HTTP 400), so the module
 * resolves one itself.
 */
import type { Profile } from '../core/transport.ts'

/**
 * Order: the `defaultProfile` setting if the host still lists it; else the
 * profile the host flags `isDefault` (the `$SHELL` login shell); else the first
 * profile (terminal-host lists `$SHELL` first). Throws when there are none.
 */
export function resolveProfileId(
  profiles: readonly Profile[],
  setting: string | undefined,
): string {
  if (setting && profiles.some((p) => p.id === setting)) return setting
  const flagged = profiles.find((p) => p.isDefault === true)
  const pick = flagged ?? profiles[0]
  if (!pick) throw new Error('no terminal profiles are available on this host')
  return pick.id
}
