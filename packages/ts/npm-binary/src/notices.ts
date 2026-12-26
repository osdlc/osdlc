/** The licence notices a binary ships with, from `cargo about`. */
import { type CommandRunner, runChecked, spawnRunner } from '@osdlc/command-seam'

import type { BinaryProduct } from './platform.ts'

/** Options for {@link thirdPartyNotices}. */
export interface ThirdPartyNoticesOptions {
  product: BinaryProduct
  /** The crate's `Cargo.toml`. A relative path is read from `cwd`, as is `configPath`. */
  manifestPath: string
  /** The `about.toml` that lists the accepted licences. */
  configPath: string
  /** The directory cargo runs in. */
  cwd: string
  /** Runs `cargo`. Defaults to spawning it; a test passes a fake. */
  runner?: CommandRunner
}

/** The part of `cargo about generate --format json` that is read. */
interface AboutJson {
  licenses: { name: string; id: string; text: string; used_by: { crate: AboutCrate }[] }[]
}

interface AboutCrate {
  name: string
  version: string
  source: string | null
  repository?: string | null
}

/**
 * The text of a `THIRD_PARTY_NOTICES.md`: each licence, the crates used under
 * it and its text, from [cargo-about](https://github.com/EmbarkStudios/cargo-about),
 * which must be installed. Crates of the workspace itself are left out: they
 * ship under the binary's own licence. Throws when `cargo about` fails, as it
 * does for a crate with no licence it can find, or one that `about.toml` does not accept.
 */
export function thirdPartyNotices({
  product,
  manifestPath,
  configPath,
  cwd,
  runner = spawnRunner('cargo'),
}: ThirdPartyNoticesOptions): string {
  const { stdout } = runChecked(
    runner,
    ['about', 'generate', '--fail', '--format', 'json', '-c', configPath, '-m', manifestPath],
    { cwd },
  )
  const sections = (JSON.parse(stdout) as AboutJson).licenses.flatMap((license) => {
    const crates = license.used_by
      .map((use) => use.crate)
      // A path crate, one of the workspace's own, has no source.
      .filter((crate) => crate.source !== null)
      .sort((a, b) => a.name.localeCompare(b.name, 'en'))
      .map((c) => `- ${c.name} ${c.version}${c.repository ? ` (${c.repository})` : ''}`)
    if (crates.length === 0) return []
    const text = license.text.trimEnd()
    // Longer than any run of backticks in the text, so the text cannot end it.
    const longest = Math.max(2, ...(text.match(/`+/g) ?? []).map((run) => run.length))
    const fence = '`'.repeat(longest + 1)
    return [
      `## ${license.name} (${license.id})\n\nUsed by:\n\n${crates.join('\n')}\n\n${fence}text\n${text}\n${fence}`,
    ]
  })
  return [
    '# Third-party notices',
    '',
    `The ${product.binary} binary includes the open-source Rust crates below. Each is listed with`,
    "the license it is used under and that license's text.",
    '',
    sections.join('\n\n'),
    '',
  ].join('\n')
}
