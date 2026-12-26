/**
 * The steps between a built binary and a GitHub release: the version and tag
 * check, the build matrix, the asset names and the checksum file.
 */
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { basename, join, resolve, sep } from 'node:path'

import {
  binaryExt,
  binaryFileName,
  type BinaryProduct,
  type NpmPlatform,
  platformKey,
} from './platform.ts'

/** A platform a Rust binary is built for. */
export interface RustPlatform extends NpmPlatform {
  /** The rustc target triple. */
  readonly rustTarget: string
  /** The GitHub Actions runner that builds it. */
  readonly runner: string
  /** Plain cargo, or cargo-zigbuild for a static musl build on a glibc runner. */
  readonly builder: 'cargo' | 'zigbuild'
}

/**
 * A Rust target for each of `NPM_PLATFORMS`, in the same order. The Linux ones
 * are static musl builds, which run on glibc and musl hosts alike. A product
 * that ships for fewer platforms filters it.
 */
export const RUST_PLATFORMS: readonly RustPlatform[] = [
  {
    os: 'darwin',
    cpu: 'arm64',
    rustTarget: 'aarch64-apple-darwin',
    runner: 'macos-latest',
    builder: 'cargo',
  },
  {
    os: 'darwin',
    cpu: 'x64',
    rustTarget: 'x86_64-apple-darwin',
    runner: 'macos-latest',
    builder: 'cargo',
  },
  {
    os: 'linux',
    cpu: 'x64',
    rustTarget: 'x86_64-unknown-linux-musl',
    runner: 'ubuntu-latest',
    builder: 'zigbuild',
  },
  {
    os: 'linux',
    cpu: 'arm64',
    rustTarget: 'aarch64-unknown-linux-musl',
    runner: 'ubuntu-latest',
    builder: 'zigbuild',
  },
  {
    os: 'win32',
    cpu: 'x64',
    rustTarget: 'x86_64-pc-windows-msvc',
    runner: 'windows-latest',
    builder: 'cargo',
  },
]

/** Options for {@link releaseVersion}. */
export interface ReleaseVersionOptions {
  /** The crate's `Cargo.toml`. */
  manifestPath: string
  /** What a release tag has before the version, such as `tool/v`. */
  tagPrefix: string
  /** The version asked for, with or without a leading `v`. */
  version?: string | undefined
  /** The tag being released, with or without `refs/tags/`. */
  tag?: string | undefined
}

/**
 * The version to release: `package.version` of the crate, which the binary
 * prints and every package and asset carries. Throws when `version` or `tag`
 * is given and names another version, when `tag` does not start with
 * `tagPrefix`, and when the manifest has no version of its own
 * (`version.workspace = true` counts as none).
 */
export function releaseVersion({
  manifestPath,
  tagPrefix,
  version,
  tag,
}: ReleaseVersionOptions): string {
  const crate = manifestVersion(readFileSync(manifestPath, 'utf8'))
  if (crate === undefined) {
    throw new Error(`${manifestPath}: package.version must be a literal string`)
  }
  if (version !== undefined && version.replace(/^v/, '') !== crate) {
    throw new Error(`version ${version} was asked for, but ${manifestPath} says ${crate}`)
  }
  if (tag !== undefined) {
    const name = tag.replace(/^refs\/tags\//, '')
    if (!name.startsWith(tagPrefix)) {
      throw new Error(`tag ${name} does not start with ${tagPrefix}`)
    }
    if (name.slice(tagPrefix.length) !== crate) {
      throw new Error(`tag ${name} does not match ${manifestPath}, which says ${crate}`)
    }
  }
  return crate
}

/** The `version` string in the `[package]` table of a Cargo.toml. */
function manifestVersion(toml: string): string | undefined {
  let inPackage = false
  // A line of a multi-line string can look like a key, and a comment can hold
  // the quotes that would open one.
  const keys = toml.replace(/"""[^]*?"""|'''[^]*?'''|#.*/g, '')
  for (const line of keys.split('\n')) {
    const table = /^\s*\[\[?([^\]]+)\]\]?\s*$/.exec(line)
    if (table) {
      inPackage = table[1]!.trim() === 'package'
      continue
    }
    const version = inPackage ? /^\s*version\s*=\s*(["'])(.+?)\1/.exec(line) : null
    if (version) return version[2]
  }
  return undefined
}

/** One job of {@link buildMatrix}. */
export interface BuildMatrixEntry {
  /** The platform's key, such as `linux-x64`. */
  key: string
  rustTarget: string
  runner: string
  builder: RustPlatform['builder']
  /** The executable's file name, `.exe` included. */
  binary: string
}

/**
 * A GitHub Actions `strategy.matrix` with a job per platform. Print it with
 * `JSON.stringify` and read it in the workflow with `fromJSON`.
 */
export function buildMatrix(
  product: BinaryProduct,
  platforms: readonly RustPlatform[],
): { include: BuildMatrixEntry[] } {
  return {
    include: platforms.map((p) => ({
      key: platformKey(p),
      rustTarget: p.rustTarget,
      runner: p.runner,
      builder: p.builder,
      binary: binaryFileName(product, p),
    })),
  }
}

/**
 * The release asset one platform's binary is uploaded as, such as
 * `tool-1.0.0-x86_64-unknown-linux-musl`, with `.exe` for Windows.
 */
export function releaseAssetName(
  product: BinaryProduct,
  platform: Pick<RustPlatform, 'os' | 'rustTarget'>,
  version: string,
): string {
  return `${product.binary}-${version}-${platform.rustTarget}${binaryExt(platform)}`
}

/** One line of a `SHA256SUMS` file, as `sha256sum` prints it, with no line break. */
export function sha256Line(bytes: Uint8Array, file: string): string {
  return `${createHash('sha256').update(bytes).digest('hex')}  ${file}`
}

/**
 * Reads a `SHA256SUMS` file into a hash for each file name. Reads the text and
 * binary (`*`) forms of `sha256sum`, and throws on any other line.
 */
export function parseSha256Sums(text: string): Map<string, string> {
  const sums = new Map<string, string>()
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === '') continue
    const m = /^([0-9a-f]{64}) [ *](.+)$/.exec(line)
    if (!m) throw new Error(`not a SHA256SUMS line: ${line}`)
    sums.set(m[2]!, m[1]!)
  }
  return sums
}

/** Options for {@link writeReleaseAssets}. */
export interface ReleaseAssetsOptions {
  product: BinaryProduct
  platforms: readonly RustPlatform[]
  version: string
  /** Where a platform's built binary is. */
  binaryPath: (platform: RustPlatform) => string
  /** Other files to put in the release, such as the licences, under their own names. */
  files?: readonly string[]
  /** The folder to write. It is emptied first, so it holds this release only. */
  outDir: string
}

/**
 * Writes a release's files into `outDir`: each platform's binary under its
 * {@link releaseAssetName}, a `SHA256SUMS` for the binaries in the order of
 * `platforms`, and `files`. Returns the paths written. Every input is read
 * before `outDir` is emptied, so a missing binary leaves it as it was.
 */
export function writeReleaseAssets({
  product,
  platforms,
  version,
  binaryPath,
  files = [],
  outDir,
}: ReleaseAssetsOptions): string[] {
  const assets = [
    ...platforms.map((p) => ({
      name: releaseAssetName(product, p, version),
      source: binaryPath(p),
      mode: 0o755,
    })),
    ...files.map((source) => ({ name: basename(source), source, mode: 0o644 })),
  ].map((asset) => ({ ...asset, bytes: readFileSync(asset.source) }))

  const names = new Set(['SHA256SUMS'])
  for (const { name, source } of assets) {
    if (names.has(name)) throw new Error(`two release assets are named ${name}`)
    names.add(name)
    if (resolve(source).startsWith(resolve(outDir) + sep)) {
      throw new Error(`${source} is in ${outDir}, which is emptied first`)
    }
  }

  rmSync(outDir, { recursive: true, force: true })
  mkdirSync(outDir, { recursive: true })
  for (const { name, bytes, mode } of assets) writeFileSync(join(outDir, name), bytes, { mode })
  const sums = assets.slice(0, platforms.length).map((a) => `${sha256Line(a.bytes, a.name)}\n`)
  writeFileSync(join(outDir, 'SHA256SUMS'), sums.join(''))
  return [...names].map((name) => join(outDir, name)).sort()
}

/**
 * `template` with each `{{key}}` replaced by its value, for the README of a
 * platform package. A key with no value is left as it is.
 */
export function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{\{(\w+)\}\}/g, (whole, key: string) =>
    Object.hasOwn(values, key) ? values[key]! : whole,
  )
}
