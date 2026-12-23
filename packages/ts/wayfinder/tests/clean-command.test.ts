/**
 * `way clean`. HOME is a throwaway directory and the environment is empty in
 * every test. A test that let either default would delete the developer's
 * real stores.
 */

import { afterAll, describe, expect, test } from 'vitest'
import {
  chmod,
  lstat,
  mkdir,
  readdir,
  readFile,
  rm,
  stat,
  symlink,
  writeFile,
} from 'node:fs/promises'
import { dirname, join, relative } from 'node:path'

import { renderShim } from '@osdlc/cli-tool/devlink'

import { CONFIG_SCHEMA_URL } from '../src/config.ts'
import { WAYFINDER_SPEC } from '../src/devlink.ts'
import { runWay, wayApp } from './app-support.ts'
import { fixtureRoot, removeRoot } from './support.ts'

const roots: string[] = []
afterAll(async () => {
  await Promise.all(roots.map(removeRoot))
})

const exists = async (path: string): Promise<boolean> =>
  await stat(path).then(
    () => true,
    () => false,
  )

async function put(path: string, body = '{}'): Promise<void> {
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, body)
}

/** A home with the cache, trust store and user config at their xdg paths. */
async function populated(): Promise<{
  home: string
  cache: string
  trust: string
  config: string
}> {
  const home = await fixtureRoot({})
  roots.push(home)
  const p = {
    home,
    cache: join(home, '.cache', 'wayfinder'),
    trust: join(home, '.local', 'state', 'wayfinder', 'trusted'),
    config: join(home, '.config', 'wayfinder', 'config.json'),
  }
  await put(join(p.cache, 'reports', 'v2', 'a.json'))
  await put(join(p.trust, 'repo-abc'), '')
  await put(p.config)
  return p
}

const clean = (home: string, argv: string[], env: Record<string, string> = {}) =>
  runWay(['clean', ...argv], { cwd: home, home, env, app: wayApp({ platform: 'linux' }) })

describe('way clean', () => {
  test('with no flag it reports every store and removes nothing', async () => {
    const p = await populated()
    const ran = await clean(p.home, [])
    expect(ran.exit).toBe(0)
    for (const flag of ['--cache', '--trust', '--user-config', '--dev'])
      expect(ran.out).toContain(flag)
    expect(ran.out).toContain('Nothing was removed.')
    // Every store's text starts in one column, --user-config's too.
    const starts = ran.out
      .split('\n')
      .filter((l) => /^ {2}--/.test(l))
      .map((l) => l.search(/(?<=^ {2}--\S+ +)\S/))
    expect(new Set(starts).size).toBe(1)
    expect(await exists(p.cache)).toBe(true)
    expect(await exists(p.config)).toBe(true)
  })

  test('the report lines up every store under the longest flag', async () => {
    const p = await populated()
    const lines = (await clean(p.home, [])).out.split('\n')
    const starts = lines
      .filter((l) => /^ {2}--/.test(l))
      .map((l) => l.search(/(?<=^ {2}--\S+ +)\S/))
    expect(new Set(starts).size).toBe(1)
    const paths = lines.filter((l) => l.includes(p.home)).map((l) => l.search(/\S/))
    expect(new Set([...paths, ...starts]).size).toBe(1)
  })

  test('--json reports sizes, and null for an empty store', async () => {
    const p = await populated()
    const ran = await clean(p.home, ['--json'])
    const stores = (ran.json() as { stores: { key: string; bytes: number | null }[] }).stores
    expect(stores.map((s) => s.key)).toEqual(['cache', 'trust', 'config', 'dev'])
    expect(stores.find((s) => s.key === 'config')?.bytes).toBe(2)
    expect(stores.find((s) => s.key === 'dev')?.bytes).toBeNull()
  })

  test('--cache removes the cache only, and prunes nothing above the base', async () => {
    const p = await populated()
    const ran = await clean(p.home, ['--cache'])
    expect(ran.exit).toBe(0)
    expect(ran.out).toContain('removed stored probe results')
    expect(await exists(p.cache)).toBe(false)
    expect(await exists(join(p.home, '.cache'))).toBe(true)
    expect(await exists(p.trust)).toBe(true)
  })

  test('--trust removes the store, prunes its empty parent and says trust is asked again', async () => {
    const p = await populated()
    const ran = await clean(p.home, ['--trust'])
    expect(ran.exit).toBe(0)
    expect(ran.err).toContain('will ask again')
    expect(await exists(join(p.home, '.local', 'state', 'wayfinder'))).toBe(false)
    expect(await exists(join(p.home, '.local', 'state'))).toBe(true)
  })

  test('a parent that still holds something is kept', async () => {
    const p = await populated()
    await put(join(p.home, '.local', 'state', 'wayfinder', 'other'))
    await clean(p.home, ['--trust'])
    expect(await readdir(join(p.home, '.local', 'state', 'wayfinder'))).toEqual(['other'])
  })

  test('--config without --yes is a usage error naming the file, and removes nothing', async () => {
    const p = await populated()
    const ran = await clean(p.home, ['--user-config'])
    expect(ran.exit).toBe(2)
    expect(ran.err).toContain(p.config)
    expect(ran.err).toContain('needs --yes')
    expect(await exists(p.config)).toBe(true)
  })

  test('--config --yes removes the file and its empty directory', async () => {
    const p = await populated()
    expect((await clean(p.home, ['--user-config', '--yes'])).exit).toBe(0)
    expect(await exists(join(p.home, '.config', 'wayfinder'))).toBe(false)
  })

  test('a config WAYFINDER_CONFIG names is named in the report, the refusal and before removal', async () => {
    const p = await populated()
    const own = join(p.home, 'dotfiles', 'way.json')
    await put(own, JSON.stringify({ $schema: CONFIG_SCHEMA_URL }))
    const env = { WAYFINDER_CONFIG: own }
    expect((await clean(p.home, [], env)).out).toContain('from WAYFINDER_CONFIG')
    const refused = await clean(p.home, ['--user-config'], env)
    expect(refused.err).toContain('named by WAYFINDER_CONFIG')
    const ran = await clean(p.home, ['--user-config', '--yes'], env)
    expect(ran.err).toContain(`removing ${own}, which WAYFINDER_CONFIG names`)
    expect(await exists(own)).toBe(false)
    // Nothing above a file the variable names is removed.
    expect(await exists(join(p.home, 'dotfiles'))).toBe(true)
    expect(await exists(p.config)).toBe(true)
  })

  test('a WAYFINDER_CONFIG that names the home or a directory is not removed', async () => {
    // '/' is left out: a regression would then remove the real filesystem.
    for (const named of ['~', '~/', 'dir']) {
      const p = await populated()
      const sentinel = join(p.home, 'keep.txt')
      await put(sentinel, 'mine')
      const dir = join(p.home, 'somedir')
      await put(join(dir, 'inside.txt'), 'mine')
      const value = named === 'dir' ? dir : named
      const ran = await clean(p.home, ['--user-config', '--yes'], { WAYFINDER_CONFIG: value })
      expect(ran.exit, named).toBe(1)
      expect(ran.err).toContain('not removing')
      expect(await exists(sentinel)).toBe(true)
      expect(await exists(join(dir, 'inside.txt'))).toBe(true)
    }
  })

  // The app runs as linux, which ignores a drive-letter WAYFINDER_CACHE_DIR.
  test.skipIf(process.platform === 'win32')(
    'a store that holds the home under a "..x" directory is not removed',
    async () => {
      // `..x` is a name, not `..`: the home is inside the store.
      const root = await fixtureRoot({})
      roots.push(root)
      const env = { WAYFINDER_CACHE_DIR: join(root, 'base') }
      const report = (await clean(root, ['--json'], env)).json() as {
        stores: { key: string; path: string }[]
      }
      const cache = report.stores.find((s) => s.key === 'cache')!.path
      const home = join(cache, '..x', 'home')
      const sentinel = join(home, 'keep.txt')
      await put(sentinel, 'mine')
      // The cache now holds the other stores under the home too. --yes passes
      // that overlap check, so the home check is the one that refuses.
      const ran = await clean(home, ['--cache', '--yes'], env)
      expect(ran.exit).toBe(1)
      expect(ran.err).toContain('not removing')
      expect(ran.err).toContain('it is the home directory, a directory above it')
      expect(await exists(sentinel)).toBe(true)
    },
  )

  test.skipIf(process.platform === 'win32')(
    'a store that holds the home through a symbolic link above it is not removed',
    async () => {
      // `alias` links to `real`, so the cache's real path holds the home while
      // its text, under `alias`, does not.
      const root = await fixtureRoot({})
      roots.push(root)
      const real = join(root, 'real')
      await mkdir(real, { recursive: true })
      await symlink(real, join(root, 'alias'))
      const env = { WAYFINDER_CACHE_DIR: join(root, 'alias', 'base') }
      const report = (await clean(root, ['--json'], env)).json() as {
        stores: { key: string; path: string }[]
      }
      const cache = report.stores.find((s) => s.key === 'cache')!.path
      const home = join(real, relative(join(root, 'alias'), cache), 'home')
      const sentinel = join(home, 'keep.txt')
      await put(sentinel, 'mine')
      const ran = await clean(home, ['--cache', '--yes'], env)
      expect(ran.exit).toBe(1)
      expect(ran.err).toContain('not removing')
      expect(ran.err).toContain('it is the home directory, a directory above it')
      expect(await exists(sentinel)).toBe(true)
    },
  )

  test('a WAYFINDER_CONFIG file wayfinder did not write is not removed', async () => {
    const p = await populated()
    const own = join(p.home, 'notes.json')
    await put(own, '{"mine": true}')
    const ran = await clean(p.home, ['--user-config', '--yes'], { WAYFINDER_CONFIG: own })
    expect(ran.exit).toBe(1)
    expect(ran.err).toContain("it may not be wayfinder's; remove it yourself")
    expect(await exists(own)).toBe(true)
  })

  test('a WAYFINDER_CONFIG file wayfinder wrote is removed, a byte order mark in front or not', async () => {
    const p = await populated()
    const own = join(p.home, 'mine.json')
    await put(own, `\uFEFF${JSON.stringify({ $schema: CONFIG_SCHEMA_URL })}`)
    const ran = await clean(p.home, ['--user-config', '--yes'], { WAYFINDER_CONFIG: own })
    expect(ran.exit).toBe(0)
    expect(await exists(own)).toBe(false)
  })

  test('a relative WAYFINDER_CONFIG is ignored, and says so when the user config is concerned', async () => {
    const p = await populated()
    const env = { WAYFINDER_CONFIG: 'mine.json' }
    const ignored = /WAYFINDER_CONFIG=mine\.json is ignored/
    expect((await clean(p.home, [], env)).err).toMatch(ignored)
    expect((await clean(p.home, ['--cache'], env)).err).not.toMatch(ignored)
    const ran = await clean(p.home, ['--user-config', '--yes'], env)
    expect(ran.err).toMatch(ignored)
    expect(await exists(p.config)).toBe(false)
  })

  test('a user config path that is a directory is not removed', async () => {
    const home = await fixtureRoot({})
    roots.push(home)
    const config = join(home, '.config', 'wayfinder', 'config.json')
    await put(join(config, 'inside.txt'))
    const ran = await clean(home, ['--user-config', '--yes'])
    expect(ran.exit).toBe(1)
    expect(ran.err).toContain('it is not a file')
    expect(await exists(join(config, 'inside.txt'))).toBe(true)
  })

  test.skipIf(process.platform === 'win32')(
    'a user config that is a symbolic link is removed, not the file it points at',
    async () => {
      const p = await populated()
      const target = join(p.home, 'dotfiles', 'config.json')
      await put(target, '{"mine": true}')
      await rm(p.config)
      await symlink(target, p.config)
      const ran = await clean(p.home, ['--user-config', '--yes'])
      expect(ran.exit).toBe(0)
      await expect(lstat(p.config)).rejects.toThrow()
      expect(await readFile(target, 'utf-8')).toBe('{"mine": true}')
    },
  )

  test('a cache path that is a file is not removed', async () => {
    const home = await fixtureRoot({})
    roots.push(home)
    const cache = join(home, '.cache', 'wayfinder')
    await put(cache, 'mine')
    const ran = await clean(home, ['--cache'])
    expect(ran.exit).toBe(1)
    expect(ran.err).toContain('it is not a directory')
    expect(await readFile(cache, 'utf-8')).toBe('mine')
  })

  test.skipIf(process.platform === 'win32')(
    'a cache path that is a symbolic link to a directory is not followed or removed',
    async () => {
      const home = await fixtureRoot({})
      roots.push(home)
      const elsewhere = join(home, 'elsewhere')
      await put(join(elsewhere, 'keep.txt'), 'mine')
      const cache = join(home, '.cache', 'wayfinder')
      await mkdir(dirname(cache), { recursive: true })
      await symlink(elsewhere, cache)
      const ran = await clean(home, ['--cache'])
      expect(ran.exit).toBe(1)
      expect(ran.err).toContain('it is not a directory')
      expect((await lstat(cache)).isSymbolicLink()).toBe(true)
      expect(await readFile(join(elsewhere, 'keep.txt'), 'utf-8')).toBe('mine')
    },
  )

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'a store that will not delete stops the run before the next store',
    async () => {
      const p = await populated()
      // The cache's reports directory cannot lose its entries.
      const reports = join(p.cache, 'reports')
      await chmod(reports, 0o500)
      try {
        const ran = await clean(p.home, ['--cache', '--trust', '--json'])
        expect(ran.exit).toBe(1)
        expect(ran.err).toContain(`could not remove ${p.cache}`)
        const { stores } = ran.json() as { stores: { key: string; removed: boolean }[] }
        expect(stores).toEqual([expect.objectContaining({ key: 'cache', removed: false })])
        expect(await exists(p.trust)).toBe(true)
      } finally {
        await chmod(reports, 0o700)
      }
    },
  )

  test('--dev removes link state and the marked shims, and leaves other files on PATH', async () => {
    const p = await populated()
    const state = join(p.home, '.config', 'way')
    await put(join(state, 'link.json'))
    const bin = join(p.home, '.local', 'bin')
    await put(join(bin, 'way'), renderShim(WAYFINDER_SPEC, '/checkout/bin/way.js'))
    await put(join(bin, 'wayfinder'), '#!/bin/sh\necho mine\n')
    const report = await clean(p.home, [])
    expect(report.out).toContain('the way shim')
    expect(report.out).not.toContain('the wayfinder shim')
    const ran = await clean(p.home, ['--dev'])
    expect(ran.exit).toBe(0)
    expect(await exists(state)).toBe(false)
    expect(await exists(join(bin, 'way'))).toBe(false)
    expect(await exists(join(bin, 'wayfinder'))).toBe(true)
  })

  test('--legacy removes the files under the old name, and is listed only when they exist', async () => {
    const p = await populated()
    expect((await clean(p.home, [])).out).not.toContain('--legacy')
    const old = join(p.home, '.config', 'waypost', 'config.json')
    await put(old)
    expect((await clean(p.home, [])).out).toContain('--legacy')
    expect((await clean(p.home, ['--legacy'])).exit).toBe(0)
    expect(await exists(join(p.home, '.config', 'waypost'))).toBe(false)
    expect(await exists(p.config)).toBe(true)
  })

  test('on macOS --legacy also removes the old native link state', async () => {
    const p = await populated()
    const native = join(p.home, 'Library', 'Application Support', 'way')
    await put(join(native, 'link.json'))
    const app = wayApp({ platform: 'darwin' })
    expect((await runWay(['clean', '--legacy'], { cwd: p.home, home: p.home, app })).exit).toBe(0)
    expect(await exists(native)).toBe(false)
  })

  // Not on Windows: the injected darwin platform checks WAYFINDER_ROOT with
  // POSIX rules, and a Windows temp path is not absolute under them.
  test.skipIf(process.platform === 'win32')(
    '--legacy ignores the WAYFINDER_* overrides, so it never reaches a live store',
    async () => {
      const p = await populated()
      const env = { WAYFINDER_ROOT: join(p.home, 'Library', 'Application Support') }
      const app = wayApp({ platform: 'darwin' })
      const report = await runWay(['clean', '--json'], { cwd: p.home, home: p.home, env, app })
      const stores = (report.json() as { stores: { key: string; path: string }[] }).stores
      const dev = stores.find((s) => s.key === 'dev')!.path
      await put(join(dev, 'link.json'))
      const ran = await runWay(['clean', '--legacy'], { cwd: p.home, home: p.home, env, app })
      expect(ran.exit).toBe(0)
      expect(await exists(join(dev, 'link.json'))).toBe(true)
    },
  )

  test('--legacy finds the old cache where old releases kept it, not under WAYFINDER_CACHE_DIR', async () => {
    const p = await populated()
    const mine = join(p.home, 'waypost', 'notes.txt')
    await put(mine, 'mine')
    const old = join(p.home, '.cache', 'waypost', 'a.json')
    await put(old)
    // The host platform, so WAYFINDER_CACHE_DIR is checked by the rules it is written in.
    const ran = await runWay(['clean', '--legacy'], {
      cwd: p.home,
      home: p.home,
      env: { WAYFINDER_CACHE_DIR: p.home },
      app: wayApp(),
    })
    expect(ran.exit).toBe(0)
    expect(await exists(mine)).toBe(true)
    expect(await exists(old)).toBe(false)
  })

  test('on Windows --legacy lists and removes the stores from before 0.8', async () => {
    const p = await populated()
    const app = wayApp({ platform: 'win32' })
    const report = await runWay(['clean'], { cwd: p.home, home: p.home, app })
    expect(report.out).toContain('the user config from before 0.8')
    const ran = await runWay(['clean', '--legacy'], { cwd: p.home, home: p.home, app })
    expect(ran.exit).toBe(0)
    expect(await exists(p.config)).toBe(false)
    expect(await exists(p.trust)).toBe(false)
  })

  describe("a store that overlaps another flag's store needs --yes", () => {
    /** The host's store paths with no override, so each case can aim one store at another. */
    async function defaults(home: string): Promise<Record<string, string>> {
      const ran = await runWay(['clean', '--json'], { cwd: home, home, app: wayApp() })
      const { stores } = ran.json() as { stores: { key: string; path: string }[] }
      return Object.fromEntries(stores.map((s) => [s.key, s.path]))
    }

    // The host platform, so each variable is read by the rules it is written in.
    test.each([
      // [flag, how it overlaps, the override, the store that must survive]
      [
        '--cache',
        'holds the user config',
        (d: Record<string, string>) => ({ WAYFINDER_CACHE_DIR: dirname(dirname(d['config']!)) }),
        'config',
      ],
      [
        '--cache',
        'holds the trust store',
        (d: Record<string, string>) => ({
          WAYFINDER_CACHE_DIR: dirname(dirname(d['trust']!)),
        }),
        'trust',
      ],
      [
        '--trust',
        'sits in the cache',
        (d: Record<string, string>) => ({ WAYFINDER_STATE_DIR: d['cache']! }),
        'cache',
      ],
      [
        '--trust',
        'holds the user config',
        (d: Record<string, string>) => ({ WAYFINDER_CONFIG: join(d['trust']!, 'c.json') }),
        'config',
      ],
      [
        '--dev',
        'holds the cache',
        (d: Record<string, string>) => ({ WAYFINDER_CACHE_DIR: d['dev']! }),
        'cache',
      ],
    ] as const)('%s when it %s', async (flag, _what, envOf, kept) => {
      const p = await populated()
      const env = envOf(await defaults(p.home))
      const app = wayApp()
      const report = (
        await runWay(['clean', '--json'], { cwd: p.home, home: p.home, env, app })
      ).json() as {
        stores: { key: string; path: string }[]
      }
      const path = (key: string) => report.stores.find((s) => s.key === key)!.path
      const other = path(kept)
      if (kept === 'config') await put(other)
      else await put(join(other, 'x'), '')
      const target = path(flag === '--cache' ? 'cache' : flag === '--trust' ? 'trust' : 'dev')
      await put(join(target, 'y'), '')
      const ran = await runWay(['clean', flag], { cwd: p.home, home: p.home, env, app })
      expect(ran.exit).toBe(2)
      expect(ran.err).toContain(`not removing`)
      expect(ran.err).toContain(target)
      expect(ran.err).toContain(other)
      expect(await exists(target)).toBe(true)
      expect(await exists(other)).toBe(true)
      expect(
        (await runWay(['clean', flag, '--yes'], { cwd: p.home, home: p.home, env, app })).exit,
      ).toBe(0)
      expect(await exists(target)).toBe(false)
    })

    test('stores apart from each other need no --yes', async () => {
      const p = await populated()
      expect((await clean(p.home, ['--cache', '--trust', '--dev'])).exit).toBe(0)
      expect(await exists(p.config)).toBe(true)
    })
  })

  test('--everything needs --yes, then removes every store', async () => {
    const p = await populated()
    expect((await clean(p.home, ['--everything'])).exit).toBe(2)
    expect(await exists(p.cache)).toBe(true)
    expect((await clean(p.home, ['--everything', '--yes'])).exit).toBe(0)
    for (const path of [p.cache, p.trust, p.config]) expect(await exists(path)).toBe(false)
  })

  test('a flag for an empty store says nothing is stored and exits 0', async () => {
    const home = await fixtureRoot({})
    roots.push(home)
    const ran = await clean(home, ['--cache'])
    expect(ran.exit).toBe(0)
    expect(ran.out).toContain('nothing stored at')
  })

  test('the adapters get the report but cannot remove', async () => {
    const p = await populated()
    const app = wayApp({ platform: 'linux' })
    const ctx = { cwd: p.home, env: { HOME: p.home } }
    for (const surface of ['mcp', 'http'] as const) {
      expect(await app.call(['clean'], { cache: true }, ctx, { surface })).toMatchObject({
        status: 'refused',
        reason: 'cli-only',
      })
      expect(await app.call(['clean'], {}, ctx, { surface })).toMatchObject({ status: 'ok' })
    }
    expect(await exists(p.cache)).toBe(true)
  })
})
