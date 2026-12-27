import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { fakeRunner } from '@osdlc/command-seam/testing'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import {
  type BinaryProduct,
  buildMatrix,
  checkInstall,
  fillTemplate,
  type FormulaOptions,
  NPM_PLATFORMS,
  npmTarballName,
  packPackages,
  parseSha256Sums,
  releaseAssetName,
  releaseVersion,
  renderFormula,
  RUST_PLATFORMS,
  sha256Line,
  thirdPartyNotices,
  writeFormula,
  writeReleaseAssets,
} from '../src/index.ts'

const product: BinaryProduct = {
  binary: 'tool',
  launcher: '@acme/tool',
  scope: '@acme',
  platformPrefix: 'tool',
  binaryDir: 'bin',
}

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'npm-binary-test-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

/** Writes `text` to `name` in the test's folder and returns its path. */
function file(name: string, text: string): string {
  writeFileSync(join(dir, name), text)
  return join(dir, name)
}

describe('releaseVersion', () => {
  const at = (toml: string, asked: { version?: string; tag?: string } = {}) =>
    releaseVersion({ manifestPath: file('Cargo.toml', toml), tagPrefix: 'tool/v', ...asked })
  const crate = '[package]\nname = "tool"\nversion = "1.2.0" # released\n'

  test('reads the version of the package table only', () => {
    expect(at(crate)).toBe('1.2.0')
    expect(at(`[dependencies.a]\nversion = "9.0.0"\n\n[ package ] # here\nversion='1.2.0'\n`)).toBe(
      '1.2.0',
    )
    expect(at(`${crate}rust-version = "1.80"\n[dependencies]\nversion = "3"\n`)).toBe('1.2.0')
  })

  test('is not misled by a multi-line string', () => {
    const text = `[package]\ndescription = """\nversion = "0.0.1"\n"""\nversion = "1.2.0"\n`
    expect(at(text)).toBe('1.2.0')
  })

  test('is not misled by a comment or an array of tables', () => {
    const quotes = `[package] # c\r\nname = "tool" # """\r\nversion = "1.2.0"\r\n`
    expect(at(`${quotes}[a]\nb = """x"""\nversion = "2.0.0"\n`)).toBe('1.2.0')
    expect(() => at('[package]\nname = "tool"\n[[bin]]\nversion = "9.0.0"\n')).toThrow(
      /literal string/,
    )
  })

  test('refuses a manifest with no version of its own', () => {
    expect(() => at('[package]\nversion.workspace = true\n')).toThrow(/literal string/)
    expect(() => at('[workspace.package]\nversion = "1.0.0"\n')).toThrow(/literal string/)
  })

  test('checks the version and the tag asked for', () => {
    expect(at(crate, { version: 'v1.2.0', tag: 'tool/v1.2.0' })).toBe('1.2.0')
    expect(at(crate, { tag: 'refs/tags/tool/v1.2.0' })).toBe('1.2.0')
    expect(() => at(crate, { version: '1.2.1' })).toThrow(/1\.2\.1 was asked for/)
    expect(() => at(crate, { tag: 'tool/v1.2.1' })).toThrow(/does not match/)
    expect(() => at(crate, { tag: 'other/v1.2.0' })).toThrow(/does not start with tool\/v/)
    expect(() => at(crate, { tag: '' })).toThrow(/does not start with/)
  })
})

test('there is a Rust target for each npm platform', () => {
  expect(RUST_PLATFORMS.map(({ os, cpu }) => ({ os, cpu }))).toEqual(NPM_PLATFORMS)
})

test('the matrix and asset names', () => {
  const windows = RUST_PLATFORMS.at(-1)!
  expect(buildMatrix(product, [windows])).toEqual({
    include: [
      {
        key: 'win32-x64',
        rustTarget: 'x86_64-pc-windows-msvc',
        runner: 'windows-latest',
        builder: 'cargo',
        binary: 'tool.exe',
      },
    ],
  })
  expect(RUST_PLATFORMS.map((p) => releaseAssetName(product, p, '1.0.0'))).toEqual([
    'tool-1.0.0-aarch64-apple-darwin',
    'tool-1.0.0-x86_64-apple-darwin',
    'tool-1.0.0-x86_64-unknown-linux-musl',
    'tool-1.0.0-aarch64-unknown-linux-musl',
    'tool-1.0.0-x86_64-pc-windows-msvc.exe',
  ])
})

test('checksum lines are written and read as sha256sum does', () => {
  const empty = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
  expect(sha256Line(new Uint8Array(), 'a b')).toBe(`${empty}  a b`)
  const sums = parseSha256Sums(`${empty}  a b\r\n${empty} *c\n\n`)
  expect([...sums]).toEqual([
    ['a b', empty],
    ['c', empty],
  ])
  expect(() => parseSha256Sums('nope')).toThrow(/not a SHA256SUMS line/)
})

describe('writeReleaseAssets', () => {
  const [mac, , linux] = RUST_PLATFORMS
  const platforms = [linux!, mac!]
  const options = () => ({
    product,
    platforms,
    version: '1.0.0',
    binaryPath: (p: { os: string }) => join(dir, p.os),
    outDir: join(dir, 'release'),
  })

  test('writes the binaries, their checksums and the other files', () => {
    file('linux', 'L')
    file('darwin', 'D')
    const licence = file('LICENSE', 'MIT')
    chmodSync(licence, 0o600)
    mkdirSync(join(dir, 'release'))
    file('release/stale', '')
    const written = writeReleaseAssets({ ...options(), files: [licence] })
    expect(written.map((path) => path.slice(dir.length + 1))).toEqual([
      'release/LICENSE',
      'release/SHA256SUMS',
      'release/tool-1.0.0-aarch64-apple-darwin',
      'release/tool-1.0.0-x86_64-unknown-linux-musl',
    ])
    expect(existsSync(join(dir, 'release/stale'))).toBe(false)
    expect(readFileSync(join(dir, 'release/SHA256SUMS'), 'utf8')).toBe(
      [
        sha256Line(Buffer.from('L'), 'tool-1.0.0-x86_64-unknown-linux-musl'),
        sha256Line(Buffer.from('D'), 'tool-1.0.0-aarch64-apple-darwin'),
        '',
      ].join('\n'),
    )
    if (process.platform !== 'win32') {
      expect(statSync(written[2]!).mode & 0o111).toBe(0o111)
      expect(statSync(written[0]!).mode & 0o111).toBe(0)
    }
  })

  test('a missing binary leaves an earlier release as it was', () => {
    file('linux', 'L')
    mkdirSync(join(dir, 'release'))
    file('release/before', '')
    expect(() => writeReleaseAssets(options())).toThrow(/ENOENT/)
    expect(existsSync(join(dir, 'release/before'))).toBe(true)
  })

  test('refuses a source in the folder it empties, and two files of one name', () => {
    file('linux', 'L')
    file('darwin', 'D')
    mkdirSync(join(dir, 'release'))
    const inside = file('release/NOTICES', 'n')
    expect(() => writeReleaseAssets({ ...options(), files: [inside] })).toThrow(/emptied first/)
    expect(existsSync(inside)).toBe(true)
    const sums = file('SHA256SUMS', '')
    expect(() => writeReleaseAssets({ ...options(), files: [sums] })).toThrow(/two release assets/)
  })
})

test('a template keeps the keys it has no value for', () => {
  expect(fillTemplate('{{a}} {{b}} {{a}} {{constructor}}', { a: '$&' })).toBe(
    '$& {{b}} $& {{constructor}}',
  )
})

test('the notices list each licence with its crates and text', () => {
  const crate = (name: string, source: string | null, repository?: string) => ({
    crate: { name, version: '1.0.0', source, repository },
  })
  const { runner, calls } = fakeRunner(() => ({
    stdout: JSON.stringify({
      licenses: [
        { name: 'Own', id: 'Own', text: 'own', used_by: [crate('tool', null)] },
        {
          name: 'MIT License',
          id: 'MIT',
          text: 'has ``` in it\n\n',
          used_by: [crate('zeta', 'r'), crate('alpha', 'r', 'https://x/alpha'), crate('t', null)],
        },
      ],
    }),
  }))
  const text = thirdPartyNotices({
    product,
    manifestPath: 'Cargo.toml',
    configPath: 'about.toml',
    cwd: dir,
    runner,
  })
  expect(calls.map((call) => call.argv)).toEqual([
    ['about', 'generate', '--fail', '--format', 'json', '-c', 'about.toml', '-m', 'Cargo.toml'],
  ])
  expect(text).toBe(`# Third-party notices

The tool binary includes the open-source Rust crates below. Each is listed with
the license it is used under and that license's text.

## MIT License (MIT)

Used by:

- alpha 1.0.0 (https://x/alpha)
- zeta 1.0.0

\`\`\`\`text
has \`\`\` in it
\`\`\`\`
`)
})

describe('the Homebrew formula', () => {
  const A = 'a'.repeat(64)
  const options: FormulaOptions = {
    name: 'my-tool',
    version: '1.2.0',
    desc: 'Say "hi" to #{you}',
    homepage: 'https://example.com',
    license: 'MIT OR Apache-2.0',
    urlBase: 'https://example.com/releases/tool/v1.2.0',
    livecheckTagPrefix: 'tool.x/v',
    assets: [
      { os: 'linux', cpu: 'x64', file: 'tool-1.2.0-linux', sha256: A },
      { os: 'darwin', cpu: 'x64', file: 'tool-1.2.0-mac-intel', sha256: A },
      { os: 'darwin', cpu: 'arm64', file: 'tool-1.2.0-mac', sha256: A },
    ],
  }

  test('as a whole', () => {
    expect(renderFormula(options)).toBe(`# Generated by @osdlc/npm-binary for my-tool 1.2.0.
# The release workflow rewrites this file on each release; do not edit it by hand.
class MyTool < Formula
  desc "Say \\"hi\\" to \\#{you}"
  homepage "https://example.com"
  license any_of: ["MIT", "Apache-2.0"]

  livecheck do
    url :stable
    regex(%r{^tool\\.x/v(\\d+(?:\\.\\d+)+)$}i)
    strategy :github_releases
  end

  on_macos do
    on_arm do
      url "https://example.com/releases/tool/v1.2.0/tool-1.2.0-mac"
      sha256 "${A}"
    end

    on_intel do
      url "https://example.com/releases/tool/v1.2.0/tool-1.2.0-mac-intel"
      sha256 "${A}"
    end
  end

  on_linux do
    on_intel do
      url "https://example.com/releases/tool/v1.2.0/tool-1.2.0-linux"
      sha256 "${A}"
    end
  end

  def install
    # The download is the bare binary, staged under its asset name.
    bin.install File.basename(stable.url) => "my-tool"
  end

  test do
    assert_match version.to_s, shell_output("#{bin}/my-tool --version")
  end
end
`)
  })

  test('has a version line only when a URL lacks the version', () => {
    const versionLine = /^ {2}version "1\.2\.0"$/m
    expect(renderFormula(options)).not.toMatch(versionLine)
    const urlBase = 'https://example.com/latest'
    expect(renderFormula({ ...options, urlBase })).not.toMatch(versionLine)
    const assets = [{ ...options.assets[0]!, file: 'tool' }]
    expect(renderFormula({ ...options, urlBase, assets })).toMatch(versionLine)
  })

  test('has a version line when Homebrew would misread the file name', () => {
    const has = (file: string, version = '1.2.0', urlBase = options.urlBase) => {
      const assets = [{ ...options.assets[0]!, file }]
      return renderFormula({ ...options, version, urlBase, assets }).includes(
        `  version "${version}"\n`,
      )
    }
    expect(has('tool-1.2.0-aarch64-apple-darwin')).toBe(false)
    expect(has('tool-1.2.0.tar.gz')).toBe(false)
    // The version is in urlBase for all of these.
    expect(has('tool-x86_64-apple-darwin')).toBe(true)
    expect(has('tool-linux-x64')).toBe(true)
    expect(has('tool-2-1.2.0-aarch64-apple-darwin')).toBe(true)
    expect(has('tool-1.2.0-rc.1-linux', '1.2.0-rc.1')).toBe(true)
    // Homebrew reads 64, 86.64 and 1.2.0-pre.
    expect(has('tool-1.2.0-darwin-arm64')).toBe(true)
    expect(has('tool-1.2.0-linux-amd64.tar.gz')).toBe(true)
    expect(has('tool-1.2.0-linux-amd64.gz')).toBe(true)
    expect(has('tool-1.2.0-linux-x86_64')).toBe(true)
    expect(has('tool-1.2.0-prebuilt-linux')).toBe(true)
    // It reads a GitHub release's tag first, but not one with a prefix.
    const gh = 'https://github.com/acme/tool/releases/download'
    expect(has('tool-linux-x64', '1.2.0', `${gh}/v1.2.0`)).toBe(false)
    expect(has('tool-linux-x64', '1.2.0', `${gh}/tool/v1.2.0`)).toBe(true)
  })

  test('licences', () => {
    const line = (license: string) =>
      /^ {2}license .*$/m.exec(renderFormula({ ...options, license }))?.[0].trim()
    expect(line('MIT')).toBe('license "MIT"')
    expect(line('MIT AND Zlib AND ISC')).toBe('license all_of: ["MIT", "Zlib", "ISC"]')
    for (const bad of [
      '',
      'MIT OR',
      'MIT OR A AND B',
      'MIT OR (A OR B)',
      'GPL WITH x',
      'MIT constructor Zlib',
    ]) {
      expect(() => line(bad), bad).toThrow(/license/)
    }
  })

  test('refuses what brew audit would', () => {
    const [asset] = options.assets
    const bad: Partial<FormulaOptions>[] = [
      { desc: 'The tool' },
      { desc: 'Tool.' },
      { desc: 'x'.repeat(81) },
      { desc: 'tool for x' },
      { desc: ' Tool' },
      { desc: 'My-tool does x' },
      { desc: 'My tool for x' },
      { desc: 'MyTool for x' },
      { desc: 'eBPF tracer' },
      { name: 'Bad_Name' },
      { name: '7tool' },
      { name: 'tool-' },
      { name: 'my--tool' },
      { assets: [] },
      { assets: [asset!, asset!] },
      { assets: [{ ...asset!, sha256: 'x' }] },
      { assets: [{ ...asset!, os: 'win32' as 'linux' }] },
    ]
    for (const change of bad) {
      expect(() => renderFormula({ ...options, ...change }), JSON.stringify(change)).toThrow()
    }
  })

  test('accepts what brew audit does', () => {
    for (const desc of [
      'Convert png, jpg, etc.',
      'macOS tool',
      'Another tool',
      'A/B test runner',
    ]) {
      expect(renderFormula({ ...options, desc })).toContain(`desc "${desc}"`)
    }
  })

  test('the tap never moves backwards and takes no pre-release', () => {
    const path = join(dir, 'tool.rb')
    const at = (version: string) =>
      renderFormula({ ...options, version }).replaceAll('1.2.0', version)
    const write = (version: string) => writeFormula(path, version, at(version)).written
    expect(write('1.9.0-rc.1')).toBe(false)
    expect(existsSync(path)).toBe(false)
    expect(write('1.9.0')).toBe(true)
    expect(write('1.10.0')).toBe(true)
    expect(write('1.9.1')).toBe(false)
    expect(readFileSync(path, 'utf8')).toBe(at('1.10.0'))
    expect(write('1.10.0')).toBe(true)
    writeFileSync(path, 'class Tool < Formula\n  version "2.0.0-rc.1"\nend\n')
    expect(write('1.11.0')).toBe(false)
    expect(write('2.0.0')).toBe(true)
  })

  test('a number in the tool name is not taken for the version', () => {
    const path = join(dir, 'py.rb')
    const urlBase = 'https://example.com/py3.12-tool/releases'
    const render = (version: string) => {
      const assets = [{ ...options.assets[0]!, file: `tool-${version}` }]
      return renderFormula({ ...options, version, urlBase, assets })
    }
    expect(writeFormula(path, '1.2.0', render('1.2.0')).written).toBe(true)
    expect(writeFormula(path, '1.3.0', render('1.3.0'))).toEqual({
      written: true,
      reason: 'replaces 1.2.0',
    })
  })

  test('reads the version of a formula written by hand', () => {
    const over = (line: string) =>
      writeFormula(file('hand.rb', `class Tool < Formula\n  ${line}\nend\n`), '3.0.0', '')
    const gh = 'https://github.com/acme/py3.12-tool'
    expect(over(`url "${gh}/releases/download/py3.12/v2.0.0/tool"`).reason).toBe('replaces 2.0.0')
    expect(over(`url "${gh}/archive/refs/tags/v2.1.0.tar.gz"`).reason).toBe('replaces 2.1.0')
    expect(over(`url 'https://10.0.0.5/tool-1.0.0'`).reason).toBe('replaces 1.0.0')
    expect(over(`version '9.0.0'`).written).toBe(false)
    expect(over(`url "https://10.0.0.5/tool"`)).toEqual({
      written: true,
      reason: 'replaces a formula whose version could not be read',
    })
  })

  test('makes the folder of a new tap', () => {
    const path = join(dir, 'tap/Formula/tool.rb')
    expect(writeFormula(path, '1.0.0+build-5', 'x').written).toBe(true)
    expect(readFileSync(path, 'utf8')).toBe('x')
  })

  test('a leading v or build metadata does not get past the version check', () => {
    const path = file('tool.rb', 'class Tool < Formula\n  version "2.0.0"\nend\n')
    expect(writeFormula(path, 'v1.9.0', '').written).toBe(false)
    expect(writeFormula(path, '1.9.0+build', '').written).toBe(false)
  })
})

describe('packing', () => {
  test('tarball names', () => {
    expect(npmTarballName('@acme/tool', '1.0.0')).toBe('acme-tool-1.0.0.tgz')
    expect(npmTarballName('tool', '1.0.0-rc.1')).toBe('tool-1.0.0-rc.1.tgz')
  })

  test('nothing to pack runs no npm, and a short answer is an error', () => {
    const { runner, calls } = fakeRunner(() => ({ stdout: '[]' }))
    expect(packPackages({ dirs: [], outDir: dir, runner })).toEqual([])
    expect(calls).toHaveLength(0)
    expect(() => packPackages({ dirs: ['a'], outDir: dir, runner })).toThrow(/packed 0/)
  })

  test('reads what npm 11 and npm 12 print', () => {
    const [b, a] = [{ filename: 'x-b-1.0.0.tgz' }, { filename: 'a-1.0.0.tgz' }]
    for (const printed of [[b, a], { '@x/b': b, a }]) {
      const { runner } = fakeRunner(() => ({ stdout: JSON.stringify(printed) }))
      expect(packPackages({ dirs: ['b', 'a'], outDir: dir, runner })).toEqual([
        join(dir, 'x-b-1.0.0.tgz'),
        join(dir, 'a-1.0.0.tgz'),
      ])
    }
  })

  test('checkInstall cleans up, and compares what the binary prints', () => {
    const npm = fakeRunner(() => ({}))
    const npx = fakeRunner(() => ({ stdout: 'tool version 1.0.0\n' }))
    const options = {
      product,
      version: '1.0.0',
      tarballs: ['a.tgz'],
      npmRunner: npm.runner,
      npxRunner: npx.runner,
    }
    expect(() => checkInstall(options)).toThrow(/printed "tool version 1.0.0"/)
    checkInstall({ ...options, expected: 'tool version 1.0.0' })
    const project = npm.calls[0]!.opts!.cwd!
    expect(existsSync(project)).toBe(false)
    expect(npm.calls[0]!.opts!.timeoutMs).toBe(120_000)
    expect(npx.calls[0]!.opts!.timeoutMs).toBe(120_000)
    checkInstall({ ...options, expected: 'tool version 1.0.0', timeoutMs: 5 })
    expect([npm, npx].map(({ calls }) => calls.at(-1)!.opts!.timeoutMs)).toEqual([5, 5])
  })

  test('a failing command throws, and checkInstall still cleans up', () => {
    const { runner, calls } = fakeRunner(() => ({ exitCode: 1, stderr: 'it broke' }))
    const options = { product, version: '1.0.0', tarballs: ['a.tgz'], npmRunner: runner }
    expect(() => checkInstall(options)).toThrow(/it broke/)
    expect(existsSync(calls[0]!.opts!.cwd!)).toBe(false)
    expect(() => packPackages({ dirs: ['a'], outDir: dir, runner })).toThrow(/it broke/)
    const paths = { manifestPath: 'Cargo.toml', configPath: 'about.toml', cwd: dir }
    expect(() => thirdPartyNotices({ product, ...paths, runner })).toThrow(/it broke/)
  })
})
