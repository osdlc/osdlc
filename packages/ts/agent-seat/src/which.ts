/**
 * Finding a program on `PATH`, apart from `./util.ts` because it loads `@osdlc/detect-harness`,
 * which the argv builders (`hosts/orca-argv.ts`, `hosts/herdr-app-argv.ts`) do without.
 */

import { which as whichOn } from '@osdlc/detect-harness'

/** `bin`'s path on `PATH` (PATHEXT-aware on Windows), or null. */
export function which(bin: string): string | null {
  return whichOn(bin, process.env)
}
