/** Packing a product's packages, and checking that the packed ones install and run. */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { type CommandRunner, runChecked, spawnRunner } from '@osdlc/command-seam'

import { writeJson } from './manifest.ts'
import type { BinaryProduct } from './platform.ts'

/** The file name `npm pack` gives a package: `@acme/tool` 1.0.0 is `acme-tool-1.0.0.tgz`. */
export function npmTarballName(name: string, version: string): string {
  return `${name.replace(/^@/, '').replace('/', '-')}-${version}.tgz`
}

/** Options for {@link packPackages}. */
export interface PackOptions {
  /** The package directories, each with its package.json. */
  dirs: readonly string[]
  /** Where the tarballs go. Made when it is missing. */
  outDir: string
  /** Runs `npm`. Defaults to the `npm` on `PATH`; a test passes a fake. */
  runner?: CommandRunner
}

/** Runs `npm pack` for every directory and returns the tarballs' paths, in the same order. */
export function packPackages({ dirs, outDir, runner = spawnRunner('npm') }: PackOptions): string[] {
  if (dirs.length === 0) return []
  const destination = resolve(outDir)
  mkdirSync(destination, { recursive: true })
  const { stdout } = runChecked(
    runner,
    // Absolute, because npm reads a bare `a/b` as a GitHub repository.
    ['pack', '--json', '--pack-destination', destination, ...dirs.map((dir) => resolve(dir))],
    { cwd: destination },
  )
  // An array up to npm 11, and an object keyed by package name from npm 12.
  const packed = Object.values(JSON.parse(stdout) as Record<string, { filename: string }>)
  if (packed.length !== dirs.length) {
    throw new Error(`npm pack packed ${packed.length} packages, expected ${dirs.length}`)
  }
  return packed.map(({ filename }) => join(destination, filename))
}

/** Options for {@link checkInstall}. */
export interface CheckInstallOptions {
  product: BinaryProduct
  /** The packed launcher and the packed platform package for this machine. */
  tarballs: readonly string[]
  /** What `<binary> --version` must print. Defaults to `<binary> <version>`. */
  expected?: string
  version: string
  /** How long `npm install`, and then the binary, may take. Defaults to two minutes. */
  timeoutMs?: number
  /** Runs `npm`. Defaults to the `npm` on `PATH`; a test passes a fake. */
  npmRunner?: CommandRunner
  /** Runs `npx`. Defaults to the `npx` on `PATH`; a test passes a fake. */
  npxRunner?: CommandRunner
}

/**
 * Installs the tarballs into a new project in the temporary folder, runs
 * `npx <binary> --version` there and throws unless it prints `expected`. Run it
 * before publishing: it finds a launcher that cannot find its binary, a binary
 * with no executable bit, and one built at another version. The other
 * platforms' packages, which may not be published yet, are not installed.
 * npm still looks them up, so this needs the registry.
 */
export function checkInstall({
  product,
  tarballs,
  version,
  expected = `${product.binary} ${version}`,
  timeoutMs = 120_000,
  npmRunner = spawnRunner('npm'),
  npxRunner = spawnRunner('npx'),
}: CheckInstallOptions): void {
  const project = mkdtempSync(join(tmpdir(), 'npm-binary-check-'))
  try {
    writeJson(join(project, 'package.json'), { name: 'install-check', private: true })
    runChecked(
      npmRunner,
      [
        'install',
        '--omit=optional',
        '--no-audit',
        '--no-fund',
        ...tarballs.map((path) => resolve(path)),
      ],
      { cwd: project, timeoutMs },
    )
    const { stdout } = runChecked(npxRunner, ['--no-install', product.binary, '--version'], {
      cwd: project,
      timeoutMs,
    })
    if (stdout.trim() !== expected) {
      throw new Error(
        `${product.binary} --version printed ${JSON.stringify(stdout.trim())}, expected ${JSON.stringify(expected)}`,
      )
    }
  } finally {
    rmSync(project, { recursive: true, force: true })
  }
}
