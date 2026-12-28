---
title: Releasing the binaries
sidebar:
  order: 2
description: The steps around the npm packages, from the version check to the Homebrew formula.
---

[Getting started](getting-started.md) writes and publishes the npm packages.
Most tools release the same binaries on GitHub and Homebrew too. This page lists
those steps in order. Each is one function, and none needs the others, so take
the ones you want.

The examples share these names:

```ts
import { type BinaryProduct, RUST_PLATFORMS } from '@osdlc/npm-binary'

const product: BinaryProduct = {
  binary: 'mytool',
  launcher: 'mytool',
  scope: '@mytool',
  platformPrefix: 'cli',
  binaryDir: 'bin',
}
// Leave out a platform you do not ship for.
const platforms = RUST_PLATFORMS.filter((p) => p.os !== 'win32')
```

## 1. Check the version

```ts
const version = releaseVersion({
  manifestPath: 'Cargo.toml',
  tagPrefix: 'v',
  tag: process.env.GITHUB_REF,
})
```

The crate's own version is the one every package and asset has, because it is
the one the binary prints. `releaseVersion` throws when the tag names another.
The version must be written in that `Cargo.toml`: `version.workspace = true` is
refused.

## 2. Build on a matrix

```ts
console.log(`matrix=${JSON.stringify(buildMatrix(product, platforms))}`)
```

Append that line to `$GITHUB_OUTPUT` in a first job, and read it in the next:

```yaml
build:
  needs: plan
  strategy:
    matrix: ${{ fromJSON(needs.plan.outputs.matrix) }}
  runs-on: ${{ matrix.runner }}
```

Each job has `matrix.key`, `matrix.rustTarget`, `matrix.builder` and
`matrix.binary`. The build command is yours. `builder` is `zigbuild` for the
Linux targets: [cargo-zigbuild](https://github.com/rust-cross/cargo-zigbuild)
makes the static musl builds.

## 3. Collect the licence notices

```ts
writeFileSync(
  'dist/THIRD_PARTY_NOTICES.md',
  thirdPartyNotices({
    product,
    manifestPath: 'Cargo.toml',
    configPath: 'about.toml',
    cwd: '.',
  }),
)
```

This runs [cargo-about](https://github.com/EmbarkStudios/cargo-about), which
fails for a dependency whose licence your `about.toml` does not accept. Ship the
file in the npm packages and on the release.

## 4. Check the npm packages before publishing

```ts
const tarballs = packPackages({ dirs: [hostPackageDir, launcherDir], outDir: 'dist/tarballs' })
checkInstall({ product, version, tarballs })
```

`checkInstall` installs the two tarballs in a temporary project and runs
`npx mytool --version`. It must print `mytool <version>`, as clap's `--version`
does. Pass `expected` when your tool prints something else.

## 5. Write the GitHub release's files

```ts
writeReleaseAssets({
  product,
  platforms,
  version,
  binaryPath: (p) => join('dist/binaries', platformKey(p), binaryFileName(product, p)),
  files: ['LICENSE', 'dist/THIRD_PARTY_NOTICES.md'],
  outDir: 'dist/release',
})
```

`dist/release` is emptied first, then holds `mytool-1.0.0-aarch64-apple-darwin`
and so on, `SHA256SUMS` for the binaries, and your `files`. Upload everything in
it, for example with `gh release upload`. `sha256sum -c SHA256SUMS` checks a
download.

For `cargo binstall`, the matching `pkg-url` ends in
`{ bin }-{ version }-{ target }{ binary-ext }`, with `pkg-fmt = "bin"`.

## 6. Update the Homebrew tap

```ts
const sums = parseSha256Sums(readFileSync('dist/release/SHA256SUMS', 'utf8'))
const formula = renderFormula({
  name: 'mytool',
  version,
  desc: 'Does one thing well',
  homepage: 'https://github.com/acme/mytool',
  license: 'MIT OR Apache-2.0',
  urlBase: `https://github.com/acme/mytool/releases/download/v${version}`,
  livecheckTagPrefix: 'v',
  assets: platforms.map((p) => {
    const file = releaseAssetName(product, p, version)
    return { os: p.os as 'darwin' | 'linux', cpu: p.cpu as 'arm64' | 'x64', file, sha256: sums.get(file)! }
  }),
})
const { written, reason } = writeFormula('homebrew-tap/Formula/mytool.rb', version, formula)
console.log(written ? `updated the tap: ${reason}` : `left the tap alone: ${reason}`)
```

Homebrew runs on macOS and Linux only, so leave a Windows asset out.
`writeFormula` does not commit. It leaves the tap alone for a pre-release, and
when the tap has a newer version, so re-running an old release is safe.

## Publishing from CI for the first time

npm lets CI publish without a token through a trusted publisher, but only for a
package that already exists. This library does not do that first publish.
[`@osdlc/package-checks`](https://www.npmjs.com/package/@osdlc/package-checks)
does, for packages in a pnpm workspace: `package-checks stage` publishes a
placeholder for each and adds its trusted publisher. The packages this library
writes are not in a workspace, so publish each by hand once, then add the
publisher with `npm trust github`.
