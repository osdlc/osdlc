// The release steps around the npm packages, in the order a release script runs
// them. The binary is a shell script, and cargo-about is a
// stand-in, so nothing is built. `npm pack` and the install check run
// the real npm.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { type CommandRunner, spawnRunner } from '@osdlc/command-seam'
import { afterAll, expect, test } from 'vitest'

import {
  binaryPathInPackage,
  type BinaryProduct,
  buildMatrix,
  type BuildMatrixEntry,
  checkInstall,
  type CheckInstallOptions,
  copyExecutable,
  fillTemplate,
  type FormulaAsset,
  type FormulaOptions,
  hostPlatform,
  launcherManifest,
  npmTarballName,
  type PackOptions,
  packPackages,
  parseSha256Sums,
  platformKey,
  platformManifest,
  platformPackageName,
  type ReleaseAssetsOptions,
  releaseAssetName,
  releaseVersion,
  type ReleaseVersionOptions,
  renderFormula,
  renderLauncher,
  RUST_PLATFORMS,
  type RustPlatform,
  sha256Line,
  thirdPartyNotices,
  type ThirdPartyNoticesOptions,
  writeFormula,
  type WriteFormulaResult,
  writeJson,
  writeReleaseAssets,
} from '@osdlc/npm-binary'

const out = mkdtempSync(join(tmpdir(), 'npm-binary-release-'))
afterAll(() => rmSync(out, { recursive: true, force: true }))

const product: BinaryProduct = {
  binary: 'tool',
  launcher: '@acme/tool',
  scope: '@acme',
  platformPrefix: 'tool',
  binaryDir: 'bin',
}
const platforms: readonly RustPlatform[] = RUST_PLATFORMS
const manifestPath = join(out, 'Cargo.toml')
writeFileSync(manifestPath, '[package]\nname = "tool"\nversion = "1.2.0"\n')

/** Runs `script` in Node in place of cargo, whatever the arguments. */
function standIn(script: string): CommandRunner {
  const node = spawnRunner(process.execPath)
  return { run: (_argv, options) => node.run(['-e', script], options) }
}

// 1. The version, checked against the tag that started the release.
const release: ReleaseVersionOptions = {
  manifestPath,
  tagPrefix: 'tool/v',
  tag: 'refs/tags/tool/v1.2.0',
}
const version = releaseVersion(release)

// 2. The build jobs. Each would upload its binary; here a script stands in.
const jobs: BuildMatrixEntry[] = buildMatrix(product, platforms).include
const binaryPath = (p: RustPlatform) => join(out, 'binaries', platformKey(p))
mkdirSync(join(out, 'binaries'))
for (const p of platforms) {
  writeFileSync(binaryPath(p), `#!/bin/sh\necho "tool ${version}" # ${platformKey(p)}\n`)
}

test('the version and the matrix', () => {
  expect(version).toBe('1.2.0')
  expect(jobs.map((job) => job.key)).toEqual(platforms.map(platformKey))
})

test('the notices, the release files and the formula', () => {
  const about = {
    licenses: [
      {
        name: 'MIT License',
        id: 'MIT',
        text: 'Permission is hereby granted...\n',
        used_by: [{ crate: { name: 'serde', version: '1.0.0', source: 'registry' } }],
      },
    ],
  }
  const runner = standIn(`console.log(${JSON.stringify(JSON.stringify(about))})`)
  const noticesOptions: ThirdPartyNoticesOptions = {
    product,
    manifestPath,
    configPath: 'about.toml',
    cwd: out,
    runner,
  }
  const notices = join(out, 'THIRD_PARTY_NOTICES.md')
  writeFileSync(notices, thirdPartyNotices(noticesOptions))

  const assetsOptions: ReleaseAssetsOptions = {
    product,
    platforms,
    version,
    binaryPath,
    files: [notices],
    outDir: join(out, 'release'),
  }
  expect(writeReleaseAssets(assetsOptions)).toHaveLength(platforms.length + 2)

  // A later job has only the release's SHA256SUMS.
  const sums = parseSha256Sums(readFileSync(join(out, 'release', 'SHA256SUMS'), 'utf8'))
  const linux = platforms.find((p) => platformKey(p) === 'linux-x64')!
  const file = releaseAssetName(product, linux, version)
  expect(sha256Line(readFileSync(binaryPath(linux)), file)).toBe(`${sums.get(file)}  ${file}`)

  const assets: FormulaAsset[] = [{ os: 'linux', cpu: 'x64', file, sha256: sums.get(file)! }]
  const formulaOptions: FormulaOptions = {
    name: 'tool',
    version,
    desc: 'Does one thing well',
    homepage: 'https://example.com/tool',
    license: 'MIT OR Apache-2.0',
    urlBase: `https://example.com/releases/tool/v${version}`,
    assets,
  }
  const tap = join(out, 'tool.rb')
  const first: WriteFormulaResult = writeFormula(tap, version, renderFormula(formulaOptions))
  expect(first.written).toBe(true)
  expect(writeFormula(tap, '1.1.0', '').written).toBe(false)
})

test.skipIf(process.platform === 'win32')(
  'the packages pack, install and run',
  () => {
    const host = hostPlatform(platforms)
    const name = platformPackageName(product, host)
    const hostDir = join(out, 'packages', platformKey(host))
    mkdirSync(join(hostDir, 'bin'), { recursive: true })
    writeJson(
      join(hostDir, 'package.json'),
      platformManifest(product, host, { version, description: 'The tool binary.' }),
    )
    writeFileSync(join(hostDir, 'README.md'), fillTemplate('# {{name}}\n', { name }))
    copyExecutable(binaryPath(host), join(hostDir, binaryPathInPackage(product, host)))

    const launcherDir = join(out, 'packages', 'launcher')
    mkdirSync(join(launcherDir, 'bin'), { recursive: true })
    writeJson(
      join(launcherDir, 'package.json'),
      launcherManifest(product, platforms, {
        version,
        description: 'The tool CLI.',
        launcherPath: 'bin/tool.js',
      }),
    )
    writeFileSync(join(launcherDir, 'bin', 'tool.js'), renderLauncher(product, platforms))

    const pack: PackOptions = { dirs: [hostDir, launcherDir], outDir: join(out, 'tarballs') }
    const tarballs = packPackages(pack)
    expect(tarballs).toEqual(
      [name, product.launcher].map((n) => join(out, 'tarballs', npmTarballName(n, version))),
    )
    const check: CheckInstallOptions = { product, version, tarballs }
    checkInstall(check)
    expect(() => checkInstall({ ...check, version: '9.9.9' })).toThrow(/expected "tool 9.9.9"/)
  },
  // Real npm, four times over.
  120_000,
)
