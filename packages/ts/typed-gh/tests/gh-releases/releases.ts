/**
 * The gh releases the cross-release tests run, and a cache of their binaries.
 *
 * Each release is downloaded once from its GitHub release page, checked
 * against the SHA-256 written here, and unpacked into the cache directory:
 * `$GH_RELEASES_CACHE`, or `gh-releases` under `$XDG_CACHE_HOME` (default
 * `~/.cache/osdlc-typed-gh`). A later run finds it there and downloads
 * nothing. Only Linux binaries (x64 and arm64) are listed.
 *
 * The releases are the oldest gh the libraries support (2.4.0), the releases
 * where a field or command they use first appeared (2.23.0 lacks
 * `visibility` on `repo` reads; 2.45.0 and 2.46.0 sit either side of the
 * `--json` changes the issue names), and one current release. Bump
 * `CURRENT` to a newer release with its checksums when one comes out.
 *
 * Node runs this from source (its type stripping), so it uses erasable
 * syntax only.
 */

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

import { spawnRunnerAsync } from '@osdlc/command-seam'

/** The current release the tests run besides the old ones. */
export const CURRENT = '2.106.1'

/** Every release the tests run, oldest first. */
export const GH_RELEASES = ['2.4.0', '2.23.0', '2.45.0', '2.46.0', CURRENT] as const

/** SHA-256 of each release's Linux tarball, from the release's own checksums file. */
const SHA256: Readonly<Record<string, Readonly<Record<'amd64' | 'arm64', string>>>> = {
  '2.4.0': {
    amd64: 'e3fc4ec95c95ec5e97e90c0128b9be60e8095aaaf01e1def4f0cfabc5efcecc0',
    arm64: 'd2e0a349f0caed077dc94d9fb4031fc3745fa26a1ea6e40c8cb3da9d1b7b6c82',
  },
  '2.23.0': {
    amd64: '774c4ab16e962f851664162e4d5ebe6fe2a7b8143afaf1a2ebbfd115f0517da0',
    arm64: '2f3b615a27bf495402cd612526ebab123d0b0eb70262447ec01e357d89981d39',
  },
  '2.45.0': {
    amd64: '79e89a14af6fc69163aee00e764e86d5809d0c6c77e6f229aebe7a4ed115ee67',
    arm64: 'bb62c95ecc17a8557a847483ce671bff9909f107ad1961b4efafcd521721c213',
  },
  '2.46.0': {
    amd64: 'c671d450d7c0e95c84fbc6996591fc851d396848acd53e589ee388031cee9330',
    arm64: '0b4d23c60872d3e43b94bbcf84ffd69719dc8f9d85d685deb0907774caea7b10',
  },
  '2.106.1': {
    amd64: '1bbab1a7006c882dcfb729ea48dd592958b0a681b38da26692018f941955266d',
    arm64: 'b661012cb007e5bb27ddc95946c1a4280d266f93af0c99cae7623b7480b72024',
  },
}

/** The architecture in gh's release names, or `undefined` where no binary is listed. */
function releaseArch(): 'amd64' | 'arm64' | undefined {
  if (process.platform !== 'linux') return undefined
  if (process.arch === 'x64') return 'amd64'
  if (process.arch === 'arm64') return 'arm64'
  return undefined
}

/** Why the releases cannot run here, or `undefined` when they can. */
export function releasesUnavailable(): string | undefined {
  if (releaseArch() === undefined) {
    return `gh release binaries are listed for Linux x64 and arm64 only, not ${process.platform} ${process.arch}`
  }
  return undefined
}

/** The directory the binaries are cached in. */
export function cacheDir(): string {
  const set = process.env['GH_RELEASES_CACHE']
  if (set !== undefined && set !== '') return set
  const xdg = process.env['XDG_CACHE_HOME']
  const base = xdg !== undefined && xdg !== '' ? xdg : join(homedir(), '.cache')
  return join(base, 'osdlc-typed-gh', 'gh-releases')
}

/**
 * The path of the `gh` binary of `version`, downloading it first when it is
 * not in the cache.
 *
 * @throws Error when the download fails, its checksum is wrong, or there is
 * no binary listed for this platform.
 */
export async function ghRelease(version: string): Promise<string> {
  const arch = releaseArch()
  const sums = SHA256[version]
  if (arch === undefined || sums === undefined) {
    throw new Error(releasesUnavailable() ?? `no checksum is listed for gh ${version}`)
  }
  const dir = join(cacheDir(), `${version}-linux-${arch}`)
  const binary = join(dir, 'gh')
  if (existsSync(binary)) return binary

  mkdirSync(cacheDir(), { recursive: true })
  const work = mkdtempSync(join(cacheDir(), `.${version}-`))
  try {
    const name = `gh_${version}_linux_${arch}`
    const tarball = join(work, `${name}.tar.gz`)
    const url = `https://github.com/cli/cli/releases/download/v${version}/${name}.tar.gz`
    const curl = spawnRunnerAsync('curl', { absolutePathOnly: true })
    const got = await curl.run(
      [
        '--fail',
        '--silent',
        '--show-error',
        '--location',
        '--retry',
        '3',
        '--output',
        tarball,
        url,
      ],
      {
        cwd: work,
        timeoutMs: 300_000,
      },
    )
    if (got.exitCode !== 0) {
      throw new Error(
        `could not download ${url}: ${got.stderr || got.error || `exit ${got.exitCode}`}`,
      )
    }
    const digest = createHash('sha256').update(readFileSync(tarball)).digest('hex')
    if (digest !== sums[arch]) {
      throw new Error(`${url} has SHA-256 ${digest}, expected ${sums[arch]}`)
    }
    const tar = spawnRunnerAsync('tar', { absolutePathOnly: true })
    const unpacked = await tar.run(['-xzf', tarball, '-C', work, `${name}/bin/gh`], {
      cwd: work,
      timeoutMs: 120_000,
    })
    if (unpacked.exitCode !== 0) {
      throw new Error(`could not unpack ${tarball}: ${unpacked.stderr || unpacked.error || ''}`)
    }
    mkdirSync(dir, { recursive: true })
    // Renamed into place last, so a run cut short leaves no binary behind.
    renameSync(join(work, name, 'bin', 'gh'), binary)
    return binary
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}
