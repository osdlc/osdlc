import { EventEmitter } from 'node:events'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { StreamRunner } from '@osdlc/command-seam'
import { fakeRunner } from '@osdlc/command-seam/testing'
import { afterEach, describe, expect, test, vi } from 'vitest'

import {
  type BinaryProduct,
  binaryPathInPackage,
  cargoTargetDir,
  findPlatform,
  launcherManifest,
  NPM_PLATFORMS,
  platformManifest,
  platformPackageName,
  publishPackages,
  renderLauncher,
} from '../src/index.ts'

const ROOT: BinaryProduct = {
  binary: 'tool',
  launcher: '@acme/tool',
  scope: '@acme',
  platformPrefix: 'tool',
  binaryDir: '',
}
const NESTED: BinaryProduct = { ...ROOT, launcher: 'tool', binaryDir: 'bin' }
const WIN = findPlatform(NPM_PLATFORMS, 'win32-x64')
const MAC = findPlatform(NPM_PLATFORMS, 'darwin-arm64')

describe('names', () => {
  test('platform package and binary path', () => {
    expect(platformPackageName(ROOT, WIN)).toBe('@acme/tool-win32-x64')
    expect(binaryPathInPackage(ROOT, WIN)).toBe('tool.exe')
    expect(binaryPathInPackage(NESTED, MAC)).toBe('bin/tool')
  })

  test('an empty platformPrefix gives esbuild-style names', () => {
    expect(platformPackageName({ ...ROOT, platformPrefix: '' }, MAC)).toBe('@acme/darwin-arm64')
  })

  test('any platform Node reports can be named', () => {
    const freebsd = { os: 'freebsd', cpu: 'x64' }
    expect(platformPackageName(ROOT, freebsd)).toBe('@acme/tool-freebsd-x64')
    expect(binaryPathInPackage(ROOT, freebsd)).toBe('tool')
  })

  test('a scope that is not an npm scope is refused', () => {
    expect(() => platformPackageName({ ...ROOT, scope: '' }, MAC)).toThrow(/npm scope/)
    expect(() => platformPackageName({ ...ROOT, scope: 'acme' }, MAC)).toThrow(/npm scope/)
  })

  test('an unknown platform names the known ones', () => {
    expect(() => findPlatform(NPM_PLATFORMS, 'sunos-sparc')).toThrow(/darwin-arm64/)
  })
})

describe('platformManifest', () => {
  test('without a template: gate, binary-only files, preferUnplugged last', () => {
    const m = platformManifest(ROOT, MAC, { version: '1.0.0', description: 'd' })
    expect(JSON.stringify(m)).toBe(
      JSON.stringify({
        name: '@acme/tool-darwin-arm64',
        version: '1.0.0',
        description: 'd',
        os: ['darwin'],
        cpu: ['arm64'],
        files: ['tool'],
        preferUnplugged: true,
      }),
    )
  })

  test('template fields keep their position; os and cpu append', () => {
    const m = platformManifest(NESTED, MAC, {
      version: '1.0.0',
      description: 'd',
      template: { license: 'MIT', preferUnplugged: true, files: ['bin'] },
    })
    expect(Object.keys(m)).toEqual([
      'name',
      'version',
      'description',
      'license',
      'preferUnplugged',
      'files',
      'os',
      'cpu',
    ])
  })
})

describe('template precedence', () => {
  const template = { description: 'old', license: 'MIT', name: 'wrong', version: '0.0.0' }

  test('a template name, version or description keeps its position, but the argument wins', () => {
    const p = platformManifest(ROOT, MAC, { version: '1.0.0', description: 'd', template })
    expect(Object.keys(p).slice(0, 4)).toEqual(['description', 'license', 'name', 'version'])
    expect([p.name, p.version, p.description]).toEqual(['@acme/tool-darwin-arm64', '1.0.0', 'd'])
    const l = launcherManifest(ROOT, NPM_PLATFORMS, {
      version: '1.0.0',
      description: 'd',
      launcherPath: 'bin/tool.js',
      template,
    })
    expect([l.name, l.version, l.description]).toEqual(['@acme/tool', '1.0.0', 'd'])
  })

  test('identity fields the template does not name go first', () => {
    const p = platformManifest(ROOT, MAC, {
      version: '1.0.0',
      description: 'd',
      template: { license: 'MIT', version: '0.0.0' },
    })
    expect(Object.keys(p).slice(0, 4)).toEqual(['name', 'description', 'license', 'version'])
  })

  test('the template is copied: the result shares no objects with it', () => {
    const own = { name: 'wrong', files: ['tool'], publishConfig: { access: 'public' } }
    const m = platformManifest(ROOT, MAC, { version: '1.0.0', description: 'd', template: own })
    ;(m.publishConfig as { tag?: string }).tag = 'next'
    ;(m.files as string[]).push('extra')
    expect(own).toEqual({ name: 'wrong', files: ['tool'], publishConfig: { access: 'public' } })
  })

  test("a template's files always get the binary or launcher added", () => {
    const template = { files: ['README.md'] }
    const p = platformManifest(NESTED, MAC, { version: '1.0.0', description: 'd', template })
    expect(p.files).toEqual(['README.md', 'bin/tool'])
    const l = launcherManifest(ROOT, NPM_PLATFORMS, {
      version: '1.0.0',
      description: 'd',
      launcherPath: 'bin/tool.js',
      template,
    })
    expect(l.files).toEqual(['README.md', 'bin/tool.js'])
  })

  test('a directory entry in files covers the binary inside it', () => {
    const template = { files: ['bin/', 'README.md'] }
    const p = platformManifest(NESTED, MAC, { version: '1.0.0', description: 'd', template })
    expect(p.files).toEqual(['bin/', 'README.md'])
    const l = launcherManifest(ROOT, NPM_PLATFORMS, {
      version: '1.0.0',
      description: 'd',
      launcherPath: 'bin/tool.js',
      template: { files: ['bin'] },
    })
    expect(l.files).toEqual(['bin'])
  })

  test('a launcher with a .cjs path may sit in an ESM package', () => {
    const l = launcherManifest(ROOT, NPM_PLATFORMS, {
      version: '1.0.0',
      description: 'd',
      launcherPath: 'bin/tool.cjs',
      template: { type: 'module' },
    })
    expect(l.type).toBe('module')
  })

  test('a launcher template that makes it ESM is refused', () => {
    expect(() =>
      launcherManifest(ROOT, NPM_PLATFORMS, {
        version: '1.0.0',
        description: 'd',
        launcherPath: 'bin/tool.js',
        template: { type: 'module' },
      }),
    ).toThrow(/CommonJS/)
  })
})

describe('launcherManifest', () => {
  test('an .mjs launcher path is refused: Node would run the CommonJS launcher as ESM', () => {
    for (const template of [{}, { type: 'module' }]) {
      expect(() =>
        launcherManifest(ROOT, NPM_PLATFORMS, {
          version: '1.0.0',
          description: 'd',
          launcherPath: 'bin/tool.mjs',
          template,
        }),
      ).toThrow(/"bin\/tool\.mjs" as an ES module/)
    }
  })

  test("a template's engines replaces the default whole", () => {
    const m = launcherManifest(ROOT, NPM_PLATFORMS, {
      version: '1.0.0',
      description: 'd',
      launcherPath: 'bin/tool.js',
      template: { engines: { npm: '>=9' } },
    })
    expect(m.engines).toEqual({ npm: '>=9' })
  })

  test('defaults files and engines; every platform is optional at the same version', () => {
    const m = launcherManifest(ROOT, NPM_PLATFORMS, {
      version: '2.0.0',
      description: 'd',
      launcherPath: 'bin/tool.js',
    })
    expect(Object.keys(m)).toEqual([
      'name',
      'version',
      'description',
      'bin',
      'files',
      'optionalDependencies',
      'engines',
    ])
    expect(m.bin).toEqual({ tool: 'bin/tool.js' })
    expect(Object.values(m.optionalDependencies as object)).toEqual(Array(5).fill('2.0.0'))
  })
})

/** The rendered launcher without its shebang, ready for `new Function`. */
function launcherBody(product: BinaryProduct, debugEnv = ''): string {
  return renderLauncher(product, NPM_PLATFORMS, { debugEnv }).replace(/^#!.*\n/, '')
}

describe('renderLauncher', () => {
  test('fills every placeholder', () => {
    const js = renderLauncher(NESTED, NPM_PLATFORMS, { debugEnv: 'TOOL_DEBUG' })
    expect(js).not.toMatch(/\{\{\w+\}\}/)
    expect(js).toContain(`const DEBUG_ENV = "TOOL_DEBUG"`)
    expect(js).toContain(`const BINARY = "tool"`)
  })

  test('quotes and backslashes in names reach the launcher unchanged', () => {
    const odd: BinaryProduct = {
      binary: `it's\\a"tool`,
      launcher: `@acme/it's`,
      scope: '@acme',
      platformPrefix: `p\\q`,
      binaryDir: '',
    }
    const js = launcherBody(odd, `X'Y`)
    const constants = new Function(
      'require',
      `${js.slice(0, js.indexOf('function binaryPath'))}; return { PLATFORM_PACKAGES, BINARY, LAUNCHER, DEBUG_ENV }`,
    )(() => ({}))
    expect(constants.BINARY).toBe(`it's\\a"tool`)
    expect(constants.LAUNCHER).toBe(`@acme/it's`)
    expect(constants.DEBUG_ENV).toBe(`X'Y`)
    expect(constants.PLATFORM_PACKAGES['win32-x64']).toEqual({
      package: `@acme/p\\q-win32-x64`,
      binary: `it's\\a"tool.exe`,
    })
  })
})

interface LauncherRun {
  platform?: string
  arch?: string
  /** Whether the platform package resolves. */
  resolves?: boolean
  debugEnv?: string
  env?: Record<string, string>
  /** Which standard streams are a terminal. */
  ttys?: { stdin?: boolean; stdout?: boolean; stderr?: boolean }
  /** A signal delivered to the launcher after it starts the child. */
  signal?: NodeJS.Signals
  /** How the child ends: exit code and signal. */
  exit?: [number | null, string | null]
  /** Whether re-raising a signal on the launcher throws, as on Windows. */
  selfKillThrows?: boolean
  /** Whether the binary file exists inside the platform package. */
  binaryExists?: boolean
  /** An error the child emits, such as when it could not start. */
  childError?: Error
  /** An error `spawn` throws, as Node does for every failure but a few. */
  spawnThrows?: Error
}

/**
 * Runs the rendered launcher against a stub `process`, `require` and `spawn`.
 * Returns what it wrote, the exit codes it asked for, the signals it sent to
 * the child, the signals it raised on itself, and the signals it listens to.
 */
function runLauncher({
  platform = 'darwin',
  arch = 'arm64',
  resolves = true,
  debugEnv = '',
  env = {},
  ttys = {},
  signal,
  exit,
  selfKillThrows = false,
  binaryExists = true,
  childError,
  spawnThrows,
}: LauncherRun = {}) {
  let stderr = ''
  const exitCodes: number[] = []
  const childKills: string[] = []
  const selfKills: string[] = []
  const child = Object.assign(new EventEmitter(), {
    kill: (s: string) => {
      childKills.push(s)
    },
  })
  const stream = (isTTY: boolean | undefined) => ({ isTTY: isTTY === true })
  const proc = Object.assign(new EventEmitter(), {
    platform,
    arch,
    argv: ['node', 'launcher.js'],
    env,
    pid: 1,
    stdin: stream(ttys.stdin),
    stdout: stream(ttys.stdout),
    stderr: {
      ...stream(ttys.stderr),
      write: (s: string) => {
        stderr += s
        return true
      },
    },
    exit: (code: number) => {
      exitCodes.push(code)
    },
    kill: (_pid: number, s: string) => {
      if (selfKillThrows) throw new Error('not supported')
      selfKills.push(s)
    },
  })
  const modules: Record<string, unknown> = {
    'node:child_process': {
      spawn: () => {
        if (spawnThrows) throw spawnThrows
        return child
      },
    },
    'node:fs': { existsSync: () => binaryExists },
    'node:os': { constants: { signals: { SIGTERM: 15 } } },
    'node:path': { join: (...p: string[]) => p.join('/'), dirname: () => '/pkg' },
  }
  const req = Object.assign((id: string) => modules[id], {
    resolve: () => {
      if (!resolves) throw new Error('not found')
      return '/pkg/package.json'
    },
  })
  new Function('require', 'process', launcherBody(ROOT, debugEnv))(req, proc)
  const listening = proc.eventNames().map(String)
  if (signal) proc.emit(signal, signal)
  if (childError) child.emit('error', childError)
  if (exit) child.emit('exit', ...exit)
  return { stderr, exitCodes, childKills, selfKills, listening }
}

describe('launcher', () => {
  test('a host with no build gets an error naming the supported platforms', () => {
    const { stderr, exitCodes } = runLauncher({ platform: 'sunos', arch: 'x64' })
    expect(stderr).toBe(
      'tool has no build for sunos-x64. Supported: darwin-arm64, darwin-x64, linux-x64, linux-arm64, win32-x64.\n',
    )
    expect(exitCodes[0]).toBe(1)
  })

  test('a missing platform package names it and the optional-dependency causes', () => {
    const { stderr } = runLauncher({ resolves: false })
    expect(stderr).toMatch(/the platform package @acme\/tool-darwin-arm64 is not installed/)
    expect(stderr).toMatch(/turned off \(--omit=optional/)
  })

  test('the debug variable prints what was resolved', () => {
    const { stderr } = runLauncher({ debugEnv: 'TOOL_DEBUG', env: { TOOL_DEBUG: '1' } })
    expect(stderr).toBe(
      'tool launcher: platform=darwin-arm64 package=@acme/tool-darwin-arm64 binary=/pkg/tool\n',
    )
  })

  test('an installed package without its binary says to reinstall', () => {
    const { stderr, exitCodes } = runLauncher({ binaryExists: false })
    expect(stderr).toBe(
      'tool: @acme/tool-darwin-arm64 is installed but its binary /pkg/tool is missing; try reinstalling.\n',
    )
    expect(exitCodes[0]).toBe(1)
  })

  test('a binary that cannot start is reported, exit 1', () => {
    const { stderr, exitCodes } = runLauncher({ childError: new Error('spawn /pkg/tool EACCES') })
    expect(stderr).toBe('tool: could not run /pkg/tool: spawn /pkg/tool EACCES\n')
    expect(exitCodes).toEqual([1])
  })

  test('a spawn that throws is reported the same way, with no stack trace', () => {
    const { stderr, exitCodes } = runLauncher({ spawnThrows: new Error('spawn ETXTBSY') })
    expect(stderr).toBe('tool: could not run /pkg/tool: spawn ETXTBSY\n')
    expect(exitCodes).toEqual([1])
  })

  test('a signal that cannot be forwarded leaves the launcher waiting for the binary', () => {
    const childError = Object.assign(new Error('kill EPERM'), { syscall: 'kill' })
    const { stderr, exitCodes } = runLauncher({ signal: 'SIGTERM', childError, exit: [3, null] })
    expect(stderr).toBe('')
    expect(exitCodes).toEqual([3])
  })

  test('the child exit code passes through', () => {
    expect(runLauncher({ exit: [3, null] }).exitCodes).toEqual([3])
  })

  test("the child's signal is re-raised on the launcher", () => {
    expect(runLauncher({ exit: [null, 'SIGTERM'] }).selfKills).toEqual(['SIGTERM'])
  })

  test('a signal that cannot be re-raised (Windows) exits 128 + signal number', () => {
    const { selfKills, exitCodes } = runLauncher({
      platform: 'win32',
      arch: 'x64',
      exit: [null, 'SIGTERM'],
      selfKillThrows: true,
    })
    expect(selfKills).toEqual([])
    // The stub exit returns, so later calls also record; the first one is the real exit.
    expect(exitCodes[0]).toBe(143)
  })
})

describe('launcher signal forwarding', () => {
  const allTty = { stdin: true, stdout: true, stderr: true }

  test('a terminal Ctrl-C is not forwarded: the child already has it from its process group', () => {
    expect(runLauncher({ signal: 'SIGINT', ttys: allTty }).childKills).toEqual([])
  })

  test('a Ctrl-C is not forwarded when only stdout or stderr is a terminal (`echo x | bin`)', () => {
    expect(
      runLauncher({ signal: 'SIGINT', ttys: { stdout: true, stderr: true } }).childKills,
    ).toEqual([])
    expect(runLauncher({ signal: 'SIGINT', ttys: { stderr: true } }).childKills).toEqual([])
  })

  test('SIGINT is forwarded when no standard stream is a terminal', () => {
    expect(runLauncher({ signal: 'SIGINT' }).childKills).toEqual(['SIGINT'])
  })

  test('SIGINT is never forwarded on Windows: the child gets the console Ctrl-C itself', () => {
    expect(runLauncher({ platform: 'win32', arch: 'x64', signal: 'SIGINT' }).childKills).toEqual([])
  })

  test('SIGTERM is forwarded either way', () => {
    expect(runLauncher({ signal: 'SIGTERM', ttys: allTty }).childKills).toEqual(['SIGTERM'])
    expect(runLauncher({ signal: 'SIGTERM' }).childKills).toEqual(['SIGTERM'])
  })

  test('SIGHUP is handled except on Windows, which has none', () => {
    expect(runLauncher().listening).toContain('SIGHUP')
    expect(runLauncher({ platform: 'win32', arch: 'x64' }).listening).not.toContain('SIGHUP')
  })
})

describe('cargoTargetDir', () => {
  test('passes the manifest path and reads target_directory', () => {
    const { runner, calls } = fakeRunner({
      'metadata --no-deps --format-version 1 --manifest-path /repo/app/Cargo.toml': {
        stdout: '{"target_directory":"/repo/target"}',
      },
    })
    const dir = cargoTargetDir({ cwd: '/repo', manifestPath: '/repo/app/Cargo.toml', runner })
    expect(dir).toBe('/repo/target')
    expect(calls[0]?.opts.cwd).toBe('/repo')
  })

  test('output with no target_directory is an error', () => {
    const { runner } = fakeRunner({ 'metadata --no-deps --format-version 1': { stdout: '{}' } })
    expect(() => cargoTargetDir({ cwd: '/repo', runner })).toThrow(/no target_directory/)
  })

  test('a failed cargo run throws', () => {
    const { runner } = fakeRunner({
      'metadata --no-deps --format-version 1': { exitCode: 101, stderr: 'no Cargo.toml' },
    })
    expect(() => cargoTargetDir({ cwd: '/repo', runner })).toThrow()
  })
})

describe('publishPackages', () => {
  const dirs: string[] = []
  afterEach(() => {
    for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  /**
   * Three package directories, an `npm view` that knows the `published`
   * versions, and an `npm publish` that records each run and fails for the
   * directory named in `failing`.
   */
  function setup(published: string[], failing?: string) {
    const root = mkdtempSync(join(tmpdir(), 'npm-binary-publish-'))
    dirs.push(root)
    const pkg = (name: string) => {
      const dir = join(root, name.replace('/', '__'))
      mkdirSync(dir)
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0' }))
      return dir
    }
    const { asyncRunner: viewRunner, calls: views } = fakeRunner((argv) =>
      published.includes(argv[1]!)
        ? { stdout: '1.0.0\n' }
        : { exitCode: 1, stderr: 'npm error code E404' },
    )
    const runs: string[] = []
    const publishRunner: StreamRunner = {
      run: (argv, { cwd }) => {
        const name = cwd.slice(root.length + 1).replace('__', '/')
        if (name === failing) return { exitCode: 1 }
        runs.push([name, ...argv].join(' '))
        return { exitCode: 0 }
      },
    }
    return {
      options: {
        platformDirs: [pkg('@acme/tool-linux-x64'), pkg('@acme/tool-darwin-arm64')],
        launcherDir: pkg('@acme/tool'),
        viewRunner,
        publishRunner,
      },
      runs,
      views,
      pkg,
    }
  }

  test('platform packages first, the launcher last, skipping published versions', async () => {
    const { options, runs } = setup(['@acme/tool-darwin-arm64@1.0.0'])
    const result = await publishPackages(options)
    expect(runs).toEqual(['@acme/tool-linux-x64 publish', '@acme/tool publish'])
    expect(result).toEqual({
      published: ['@acme/tool-linux-x64@1.0.0', '@acme/tool@1.0.0'],
      skipped: ['@acme/tool-darwin-arm64@1.0.0'],
    })
  })

  test('a lookup that succeeds with no output is a version not yet published', async () => {
    const { options, runs } = setup([])
    const { asyncRunner } = fakeRunner(() => ({ stdout: '' }))
    await publishPackages({ ...options, viewRunner: asyncRunner })
    expect(runs).toHaveLength(3)
  })

  test('dryRun passes --dry-run', async () => {
    const { options, runs } = setup([])
    await publishPackages({ ...options, dryRun: true })
    expect(runs).toEqual([
      '@acme/tool-linux-x64 publish --dry-run',
      '@acme/tool-darwin-arm64 publish --dry-run',
      '@acme/tool publish --dry-run',
    ])
  })

  test('a lookup that fails for another reason than E404 stops before any publish', async () => {
    const { options, runs } = setup([])
    const { asyncRunner } = fakeRunner(() => ({ exitCode: 1, stderr: 'npm error code ENOTFOUND' }))
    await expect(publishPackages({ ...options, viewRunner: asyncRunner })).rejects.toThrow(
      /ENOTFOUND/,
    )
    expect(runs).toEqual([])
  })

  test('a lookup that could not run npm says why', async () => {
    const { options, runs } = setup([])
    const { asyncRunner } = fakeRunner(() => ({
      exitCode: 1,
      neverExited: true,
      reason: 'spawn',
      error: 'spawn npm ENOENT',
    }))
    await expect(publishPackages({ ...options, viewRunner: asyncRunner })).rejects.toThrow(
      /failed in .*: spawn npm ENOENT$/,
    )
    expect(runs).toEqual([])
  })

  test("the lookup asks the registries in the package's publishConfig", async () => {
    const { options, views } = setup([])
    const lookup = async (name: string, publishConfig: object) => {
      views.length = 0
      writeFileSync(
        join(options.launcherDir, 'package.json'),
        JSON.stringify({ name, version: '1.0.0', publishConfig }),
      )
      await publishPackages({ ...options, platformDirs: [] })
      return views.map((c) => c.argv.join(' '))
    }
    const registry = 'https://npm.example.com'
    const scoped = 'https://acme.example.com'
    expect(await lookup('@acme/tool', { registry })).toEqual([
      `view @acme/tool@1.0.0 version --loglevel=error --no-json --registry=${registry}`,
    ])
    expect(
      await lookup('@acme/tool', { registry, '@acme:registry': scoped, '@other:registry': 'x' }),
    ).toEqual([
      `view @acme/tool@1.0.0 version --loglevel=error --no-json --registry=${registry} --@acme:registry=${scoped} --@other:registry=x`,
    ])
    expect(await lookup('tool', { access: 'public', tag: 'next' })).toEqual([
      'view tool@1.0.0 version --loglevel=error --no-json',
    ])
  })

  test.each(['1.0.0+5', 'v1.0.0', '=v1.0.0+5'])(
    'a published version written %s is skipped: npm publishes it as 1.0.0',
    async (version) => {
      const { options, runs } = setup([`@acme/tool@${version}`])
      writeFileSync(
        join(options.launcherDir, 'package.json'),
        JSON.stringify({ name: '@acme/tool', version }),
      )
      const result = await publishPackages({ ...options, platformDirs: [] })
      expect(result).toEqual({ published: [], skipped: [`@acme/tool@${version}`] })
      expect(runs).toEqual([])
    },
  )

  test('the real npm finds what is published, whatever its config says', async () => {
    // A registry that has @acme/tool@1.0.0 and nothing else.
    const server = createServer((request, response) => {
      const name = decodeURIComponent(request.url!.slice(1))
      response.statusCode = name === '@acme/tool' ? 200 : 404
      response.setHeader('content-type', 'application/json')
      response.end(
        JSON.stringify({
          name,
          'dist-tags': { latest: '1.0.0' },
          versions: { '1.0.0': { name, version: '1.0.0' } },
        }),
      )
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const registry = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const { options, runs, pkg } = setup([])
    const configure = (dir: string, name: string, publishConfig: object) =>
      writeFileSync(
        join(dir, 'package.json'),
        JSON.stringify({ name, version: '1.0.0', publishConfig }),
      )
    const missing = pkg('@acme/missing')
    configure(missing, '@acme/missing', { registry })
    // As for `npm publish`, the scope's registry wins. Nothing listens on port 1.
    configure(options.launcherDir, '@acme/tool', {
      registry: 'http://127.0.0.1:1',
      '@acme:registry': registry,
    })
    // `npm run --silent` and `npm_config_json` reach the npm it runs this way.
    vi.stubEnv('npm_config_loglevel', 'silent')
    vi.stubEnv('npm_config_json', 'true')
    vi.stubEnv('npm_config_noproxy', '127.0.0.1')
    vi.stubEnv('npm_config_cache', join(missing, 'cache'))
    try {
      const { publishRunner, launcherDir } = options
      const result = await publishPackages({ platformDirs: [missing], launcherDir, publishRunner })
      expect(result).toEqual({ published: ['@acme/missing@1.0.0'], skipped: ['@acme/tool@1.0.0'] })
      expect(runs).toEqual(['@acme/missing publish'])
    } finally {
      vi.unstubAllEnvs()
      server.close()
    }
    // Two runs of npm, which overrun the 5 s default on a busy CI runner.
  }, 30_000)

  test('a failed publish stops the run before the launcher', async () => {
    const { options, runs } = setup([], '@acme/tool-linux-x64')
    await expect(publishPackages(options)).rejects.toThrow(/npm publish failed/)
    expect(runs).toEqual([])
  })
})
