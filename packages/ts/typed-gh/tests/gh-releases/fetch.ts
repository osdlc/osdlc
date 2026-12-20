/**
 * Prints the gh releases the cross-release tests run, one per line as
 * `<version> <path to its gh binary>`, downloading any not yet in the cache.
 *
 *   node fetch.ts
 *
 * For a test in another language, such as the Rust crate's
 * `tests/gh_releases.rs`, which runs the same releases against `serve.ts`.
 * Exits 2, printing why, where no release binary is listed for this platform.
 *
 * Node runs it from source (its type stripping), so it uses erasable syntax
 * only.
 */

import { GH_RELEASES, ghRelease, releasesUnavailable } from './releases.ts'

const unavailable = releasesUnavailable()
if (unavailable !== undefined) {
  process.stderr.write(`${unavailable}\n`)
  process.exit(2)
}

for (const version of GH_RELEASES) {
  process.stdout.write(`${version} ${await ghRelease(version)}\n`)
}
