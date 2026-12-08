/**
 * A host's report of what runs in a pane, read as a harness id. Loads only the pure id table of
 * `@osdlc/detect-harness`, so a reply parser can use it without the rest of that package.
 */

import { harnessId } from '@osdlc/detect-harness/harnesses'

import type { Harness } from './harness.ts'

/**
 * `value` (what a host reports running in a pane) as a built-in harness id, or null when
 * it names none. An alias or binary name maps to its id (`cursor-agent` → `cursor`), by
 * `harnessId` from `@osdlc/detect-harness/harnesses`.
 */
export function harnessOrNull(value: unknown): Harness | null {
  return typeof value === 'string' ? (harnessId(value) ?? null) : null
}
