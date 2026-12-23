import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir, userInfo } from 'node:os'
import { dirname, join, normalize, sep } from 'node:path'
import { pathToFileURL } from 'node:url'

import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import {
  HOMES,
  TieredDirs,
  TieredDirsError,
  envVars,
  overrideVars,
  systemBaseDirs,
  testRoot,
} from '../src/index.ts'
import { homeMoved, isTestRunnerProcess } from '../src/base-dirs.ts'

const VENDOR = 'com.example'
const ENV = envVars('EXAMPLE')

// Fixture paths such as '/explicit' are POSIX-absolute, and a POSIX absolute
// path is relative on a Windows host. Tests that feed one to the host platform
// are skipped there, with this reason in the title.
const WIN = process.platform === 'win32'
const posixOnly = (name: string): string =>
  WIN ? `${name} [skipped on win32: POSIX-style absolute paths]` : name

// These tests drive the real process env, which the test rules read. Every
// variable they touch is restored after each test.
const XDG_VARS = ['XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_STATE_HOME']
const TOUCHED = [
  ...overrideVars(ENV),
  ...XDG_VARS,
  ENV.requireOverride,
  'NODE_ENV',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
]
let saved: Record<string, string | undefined> = {}

beforeEach(() => {
  saved = Object.fromEntries(TOUCHED.map((name) => [name, process.env[name]]))
  for (const name of [...overrideVars(ENV), ...XDG_VARS]) delete process.env[name]
  delete process.env[ENV.requireOverride]
})

afterEach(() => {
  for (const [name, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
})

/** `expression` printed as JSON by a spawned node script, with `extra` on the process env. */
function runInChild(extra: Record<string, string>, expression: string) {
  const env: Record<string, string | undefined> = { ...process.env, ...extra }
  // Node 22 before 22.18 needs the flag to run `.ts`; later versions accept it.
  const child = spawnSync(
    process.execPath,
    [
      '--experimental-strip-types',
      '--no-warnings',
      '--input-type=module',
      '-e',
      `import { envVars, systemBaseDirs, testRoot } from './src/index.ts'; console.log(JSON.stringify(${expression}))`,
    ],
    { cwd: join(import.meta.dirname, '..'), env: env as NodeJS.ProcessEnv, encoding: 'utf-8' },
  )
  return { exitCode: child.status, stdout: child.stdout, stderr: child.stderr }
}

/** `systemBaseDirs(ENV)` in a spawned node script, with `extra` on the process env. */
function resolveInChild(extra: Record<string, string>) {
  return runInChild(extra, "systemBaseDirs(envVars('EXAMPLE'))")
}

/**
 * The durable home, or the error code, that a `store-test.mjs` run by a real
 * `node --test` resolves, with `extra` on the process env.
 */
function resolveUnderNodeTest(extra: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), 'tiered-dirs-node-test-'))
  try {
    const src = pathToFileURL(join(import.meta.dirname, '..', 'src', 'index.ts')).href
    const out = join(dir, 'out.txt')
    writeFileSync(
      join(dir, 'store-test.mjs'),
      `import { writeFileSync } from 'node:fs'
import { test } from 'node:test'
import { envVars, systemBaseDirs } from ${JSON.stringify(src)}
test('resolves', () => {
  let result
  try {
    result = systemBaseDirs(envVars('EXAMPLE')).durable
  } catch (error) {
    result = error.code
  }
  writeFileSync(${JSON.stringify(out)}, result)
})
`,
    )
    const home = userInfo().homedir
    const env: Record<string, string | undefined> = {
      ...process.env,
      HOME: home,
      USERPROFILE: home,
      ...extra,
    }
    // What this Vitest worker set would make the child a test process by itself.
    for (const name of ['NODE_ENV', 'NODE_TEST_CONTEXT', 'VITEST_WORKER_ID', 'VITEST_POOL_ID']) {
      delete env[name]
    }
    const run = spawnSync(
      process.execPath,
      ['--experimental-strip-types', '--no-warnings', '--test', 'store-test.mjs'],
      { cwd: dir, env: env as NodeJS.ProcessEnv, encoding: 'utf-8' },
    )
    expect(run.status, run.stdout + run.stderr).toBe(0)
    return readFileSync(out, 'utf-8')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe('under a test runner', () => {
  test('Vitest sets NODE_ENV=test', () => {
    expect(process.env['NODE_ENV']).toBe('test')
  })

  test('the default environment resolves every home under the scratch root', () => {
    const dirs = TieredDirs.fromEnv(VENDOR, ENV)
    const root = dirname(dirs.bases.durable)
    // Unique per process, so a reused pid does not inherit old state.
    expect(root.startsWith(join(tmpdir(), `tiered-dirs-test-${process.pid}-`))).toBe(true)
    for (const home of HOMES) {
      expect(dirs.bases[home].startsWith(root + sep)).toBe(true)
    }
    expect(dirs.bases.scratch.startsWith(root + sep)).toBe(true)
    expect(TieredDirs.fromEnv(VENDOR, ENV).bases.durable).toBe(dirs.bases.durable)
  })

  test('a NODE_ENV set to another value does not turn the default off', () => {
    process.env['NODE_ENV'] = 'development'
    expect(systemBaseDirs(ENV).durable.startsWith(join(tmpdir(), 'tiered-dirs-test-'))).toBe(true)
  })

  test('a child process a test spawns gets no default', () => {
    const child = resolveInChild({ NODE_ENV: 'test' })
    expect(child.exitCode).toBe(0)
    expect(JSON.parse(child.stdout).durable.includes('tiered-dirs-test-')).toBe(false)
  })

  test.skipIf(WIN)(posixOnly('an explicit EXAMPLE_ROOT wins'), () => {
    process.env['EXAMPLE_ROOT'] = '/explicit'
    expect(systemBaseDirs(ENV).durable).toBe('/explicit/durable')
  })

  test('a test that moved HOME keeps it', () => {
    process.env['HOME'] = '/moved-home'
    expect(normalize(systemBaseDirs(ENV, { platform: 'linux' }).durable)).toBe(
      normalize('/moved-home/.local/share'),
    )
  })

  test('on Windows, a test that moved USERPROFILE keeps it', () => {
    process.env['USERPROFILE'] = 'C:\\moved-home'
    delete process.env['APPDATA']
    delete process.env['LOCALAPPDATA']
    expect(systemBaseDirs(ENV, { platform: 'win32' }).durable).toBe(
      join('C:\\moved-home', 'AppData', 'Roaming'),
    )
  })

  test('on Windows, a test that moved only HOME still gets the test root', () => {
    process.env['HOME'] = '/moved-home'
    expect(systemBaseDirs(ENV, { platform: 'win32' }).durable).toBe(join(testRoot()!, 'durable'))
  })

  test('a relative HOME does not turn the default off', () => {
    process.env['HOME'] = '.'
    expect(systemBaseDirs(ENV, { platform: 'linux' }).durable).toBe(join(testRoot()!, 'durable'))
  })

  test('the test root is accepted under every injected platform', () => {
    process.env['HOME'] = userInfo().homedir
    delete process.env['USERPROFILE']
    for (const platform of ['linux', 'darwin', 'win32']) {
      expect(systemBaseDirs(ENV, { platform }).durable).toBe(join(testRoot()!, 'durable'))
    }
  })

  test('node --test gives a *-test file the test root', () => {
    expect(resolveUnderNodeTest({})).toContain('tiered-dirs-test-')
  })

  test('a relative temp directory is refused, not used as a relative test root', () => {
    const relative = { TMPDIR: 'rel', TEMP: 'rel', TMP: 'rel' }
    expect(resolveUnderNodeTest(relative)).toBe('RELATIVE_OVERRIDE')
  })

  test('testRoot() is the root the default uses', () => {
    const root = testRoot()
    expect(root).toBeDefined()
    expect(root!.startsWith(join(tmpdir(), `tiered-dirs-test-${process.pid}-`))).toBe(true)
    expect(systemBaseDirs(ENV).durable).toBe(join(root!, 'durable'))
    expect(testRoot()).toBe(root)
  })

  test('testRoot() is undefined in a child process a test spawns', () => {
    const child = runInChild({ NODE_ENV: 'test' }, 'testRoot() ?? null')
    expect(child.exitCode).toBe(0)
    expect(JSON.parse(child.stdout)).toBeNull()
  })

  test.skipIf(WIN)(
    posixOnly('testRoot: false skips the default and resolves the per-OS table'),
    () => {
      expect(systemBaseDirs(ENV, { platform: 'linux', testRoot: true }).durable).toBe(
        join(testRoot()!, 'durable'),
      )
      const bases = systemBaseDirs(ENV, { platform: 'linux', testRoot: false })
      // An injected environment runs no test rule, so this is the plain per-OS table.
      expect(bases).toEqual(systemBaseDirs(ENV, { platform: 'linux', env: { ...process.env } }))
      expect(bases.durable.startsWith(testRoot()!)).toBe(false)
    },
  )

  test.skipIf(WIN)(posixOnly('testRoot: false still honours EXAMPLE_ROOT'), () => {
    process.env['EXAMPLE_ROOT'] = '/explicit'
    expect(systemBaseDirs(ENV, { testRoot: false }).durable).toBe('/explicit/durable')
  })

  test('testRoot: false still applies EXAMPLE_REQUIRE_OVERRIDE', () => {
    process.env[ENV.requireOverride] = '1'
    const run = (): unknown => TieredDirs.fromEnv(VENDOR, ENV, { testRoot: false })
    expect(run).toThrow(TieredDirsError)
    expect(run).toThrow(/EXAMPLE_REQUIRE_OVERRIDE is set but neither EXAMPLE_ROOT/)
    try {
      run()
    } catch (error) {
      expect((error as TieredDirsError).code).toBe('OVERRIDE_REQUIRED')
    }
    // With the default on, the test root fills the root variable first.
    expect(() => systemBaseDirs(ENV)).not.toThrow()
  })

  test('EXAMPLE_REQUIRE_OVERRIDE: overrides that move every home but runtime do not pass', () => {
    process.env[ENV.requireOverride] = '1'
    const six = { durable: '/d', config: '/c', cache: '/k', state: '/s', logs: '/l', scratch: '/t' }
    // Runtime follows only a durable the environment moves, so here it would
    // fall back to the real OS runtime directory.
    const run = (): unknown =>
      systemBaseDirs(ENV, { platform: 'linux', testRoot: false, overrides: six })
    expect(run).toThrow(/EXAMPLE_RUNTIME_DIR/)
    expect(
      systemBaseDirs(ENV, {
        platform: 'linux',
        testRoot: false,
        overrides: { ...six, runtime: '/r' },
      }).runtime,
    ).toBe('/r')
    // An override of durable alone still leaves config to fall back.
    expect(() =>
      systemBaseDirs(ENV, { platform: 'linux', testRoot: false, overrides: { durable: '/d' } }),
    ).toThrow(/EXAMPLE_CONFIG_DIR/)
  })

  test('an injected environment is the whole story', () => {
    const bases = systemBaseDirs(ENV, { platform: 'linux', env: { HOME: '/h', NODE_ENV: 'test' } })
    expect(normalize(bases.durable)).toBe(normalize('/h/.local/share'))
  })
})

// A spawned script is not a test runner process, so the require-override check runs.
describe(ENV.requireOverride, () => {
  test('refuses an OS fallback and names the fix', () => {
    const child = resolveInChild({ [ENV.requireOverride]: '1' })
    expect(child.exitCode).not.toBe(0)
    expect(child.stderr).toMatch(/TieredDirsError/)
    expect(child.stderr).toMatch(/EXAMPLE_DURABLE_DIR.*set EXAMPLE_ROOT/)
  })

  test.skipIf(WIN)(posixOnly('passes when every home is moved'), () => {
    const child = resolveInChild({
      [ENV.requireOverride]: '1',
      EXAMPLE_DURABLE_DIR: '/d',
      EXAMPLE_CONFIG_DIR: '/c',
      EXAMPLE_CACHE_DIR: '/k',
      EXAMPLE_STATE_DIR: '/st',
      EXAMPLE_LOGS_DIR: '/l',
      EXAMPLE_SCRATCH_DIR: '/s',
    })
    expect(child.exitCode).toBe(0)
    expect(JSON.parse(child.stdout).runtime).toBe('/d/run')
  })
})

describe('isTestRunnerProcess entry points', () => {
  const vitestEnv = { VITEST_WORKER_ID: '1' }
  const nodeTestEnv = { NODE_TEST_CONTEXT: 'child-v8' }
  const cases: [string, Record<string, string>, string, boolean][] = [
    ['Vitest 4 worker', vitestEnv, '/n/node_modules/vitest/dist/workers/forks.js', true],
    ['Vitest 3 forks worker', vitestEnv, '/n/node_modules/tinypool/dist/entry/process.js', true],
    ['Vitest 3 threads worker', vitestEnv, '/n/node_modules/tinypool/dist/entry/worker.js', true],
    [
      'pool id only',
      { VITEST_POOL_ID: '1' },
      '/n/node_modules/tinypool/dist/entry/process.js',
      true,
    ],
    [
      'tinypool entry without Vitest variables',
      {},
      '/n/node_modules/tinypool/dist/entry/process.js',
      false,
    ],
    ['child of a test, Vitest variables inherited', vitestEnv, '/tmp/child.mjs', false],
    ['node --test on *.test.mjs', nodeTestEnv, '/p/store.test.mjs', true],
    ['node --test on *_test.mjs', nodeTestEnv, '/p/store_test.mjs', true],
    ['node --test on *-test.mjs', nodeTestEnv, '/p/store-test.mjs', true],
    ['node --test on *-test.ts', nodeTestEnv, '/p/store-test.ts', true],
    ['*-test.ts outside node --test', { NODE_ENV: 'test' }, '/p/smoke-test.ts', false],
    ['child of a node --test test', nodeTestEnv, '/p/child.mjs', false],
    ['test-*.mjs, a name a child can have', nodeTestEnv, '/p/test-server.mjs', false],
  ]
  test.each(cases)('%s', (_name, env, entry, expected) => {
    expect(isTestRunnerProcess(env, entry)).toBe(expected)
  })
})

describe('homeMoved', () => {
  test('off Windows it compares HOME with the account home', () => {
    const moved = (env: Record<string, string>) => homeMoved(env, 'linux', '/home/ada')
    expect(moved({ HOME: '/home/ada' })).toBe(false)
    expect(moved({ HOME: '/moved' })).toBe(true)
    expect(moved({ HOME: '/home/ada/fixture' })).toBe(true)
    expect(moved({ USERPROFILE: '/moved' })).toBe(false)
  })

  const ACCOUNT = 'C:\\Users\\ada'
  const movedOnWindows = (env: Record<string, string>) => homeMoved(env, 'win32', ACCOUNT)

  test('on Windows it compares USERPROFILE, since HOME does not move the home there', () => {
    expect(movedOnWindows({ USERPROFILE: ACCOUNT, HOME: 'H:\\' })).toBe(false)
    expect(movedOnWindows({ HOME: 'H:\\' })).toBe(false)
    expect(movedOnWindows({ USERPROFILE: 'D:\\moved' })).toBe(true)
  })

  test("on Windows the home has not moved while APPDATA or LOCALAPPDATA is the account's", () => {
    for (const [name, folder] of [
      ['APPDATA', 'Roaming'],
      ['LOCALAPPDATA', 'Local'],
    ] as const) {
      const at = (dir: string) => movedOnWindows({ USERPROFILE: 'C:\\moved', [name]: dir })
      expect(at(`${ACCOUNT}\\AppData\\${folder}`)).toBe(false)
      expect(at(`c:/users/ADA/appdata/${folder}/`)).toBe(false)
      expect(at('D:\\moved\\AppData')).toBe(true)
      // The per-OS table ignores a relative value too.
      expect(at('rel')).toBe(true)
    }
  })

  test('on Windows a fixture in the account temp directory counts as moved', () => {
    const fixture = `${ACCOUNT}\\AppData\\Local\\Temp\\fixture`
    expect(
      movedOnWindows({
        USERPROFILE: `${fixture}\\home`,
        APPDATA: `${fixture}\\roaming`,
        LOCALAPPDATA: `${fixture}\\local`,
      }),
    ).toBe(true)
  })

  test('a relative value, which the home lookup counts as unset, moves nothing', () => {
    for (const value of ['', '.', 'rel', '~']) {
      expect(homeMoved({ HOME: value }, 'linux', '/home/ada')).toBe(false)
      expect(movedOnWindows({ USERPROFILE: value })).toBe(false)
    }
  })

  test('another spelling of the account home moves nothing', () => {
    expect(homeMoved({ HOME: '/home/ada/' }, 'linux', '/home/ada')).toBe(false)
    expect(movedOnWindows({ USERPROFILE: 'c:/users/ADA/' })).toBe(false)
  })

  test('the account home is the one the OS reports', () => {
    const platform = process.platform
    const name = WIN ? 'USERPROFILE' : 'HOME'
    expect(homeMoved({ [name]: userInfo().homedir }, platform)).toBe(false)
    expect(homeMoved({ [name]: join(userInfo().homedir, 'fixture') }, platform)).toBe(true)
  })
})
