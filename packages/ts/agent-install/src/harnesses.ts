/**
 * What agent-install knows about each harness: the default version it pins,
 * the shape a version must have, and the checksums of the cursor builds it
 * trusts without being told.
 */

/** A coding-agent CLI that agent-install can install. */
export type Harness = 'claude' | 'codex' | 'cursor'

/** Every harness agent-install can install, in the order help lists them. */
export const HARNESSES: readonly Harness[] = ['claude', 'codex', 'cursor']

/**
 * The version installed when none is given. A release of this package that
 * moves one of these is a minor release, so pinning this package pins them.
 */
export const DEFAULT_VERSIONS: Readonly<Record<Harness, string>> = {
  claude: '2.1.319',
  codex: '0.162.0',
  cursor: '2026.11.05-86047df',
}

/**
 * The shape each harness's version must have. A cursor build id is a date and
 * a commit, as in `2026.11.05-86047df`.
 */
export const VERSION_PATTERNS: Readonly<Record<Harness, RegExp>> = {
  claude: /^[0-9]+\.[0-9]+\.[0-9]+$/,
  codex: /^[0-9]+\.[0-9]+\.[0-9]+$/,
  cursor: /^[0-9]{4}\.[0-9]{2}\.[0-9]{2}-[0-9a-f]+$/,
}

/** An operating system agent-install runs on, as Node's `process.platform` names it. */
export type InstallPlatform = 'linux' | 'darwin'

/** A CPU architecture agent-install runs on, as Node's `process.arch` names it. */
export type InstallArch = 'x64' | 'arm64'

/**
 * SHA-256 of the cursor tarball for each build and platform that has one
 * built in. Any other cursor build needs its checksum passed in.
 */
export const CURSOR_CHECKSUMS: Readonly<
  Record<string, Readonly<Partial<Record<`${InstallPlatform}-${InstallArch}`, string>>>>
> = {
  '2026.11.05-86047df': {
    'linux-x64': '170b77786cbf4c93064d64fff12b71a178b968730561c64afc2e8e752535442e',
    'linux-arm64': '131554bfdbf683d8ebfef83a2bb46ac4e5d060f198711040b07ed063c2471871',
    'darwin-x64': '75f345ce7638ff136e5cd09c45c3b2de4e73e5f590b50655e01e826c02bd7cfa',
    'darwin-arm64': '67847e47e3ebd32b64c3fb4e6f36d475f1971b76e033b0ed6c9e01a3c1b440d7',
  },
}

/** Whether `name` is a harness agent-install can install. */
export function isHarness(name: string): name is Harness {
  return (HARNESSES as readonly string[]).includes(name)
}
