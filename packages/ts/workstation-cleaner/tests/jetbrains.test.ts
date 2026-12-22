/** The `jetbrains` plugin against a made-up home: version folders, installs, recent projects and processes. */

import { afterEach, describe, expect, test } from 'vitest'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import type { CommandRunner } from '@osdlc/command-seam'
import { z } from 'zod'

import {
  JETBRAINS_PLUGIN,
  PLUGIN_API,
  clean,
  definePlugin,
  jetbrainsPlugin as exportedPlugin,
  plan,
  pluginKit,
  survey,
  type Ctx,
  type Objection,
  type Plugin,
} from '../src/index.ts'
import {
  JETBRAINS_LEGEND,
  gone,
  javaHashHex,
  jetbrainsPlugin,
  type JetbrainsOptions,
} from '../src/jetbrains.ts'
import { contractSuite, fakeContext, tempHome, type TempHome } from '../src/testing.ts'

const NOW = new Date('2026-11-19T12:00:00Z')
const HOUR = 3_600_000
const ago = (hours: number): Date => new Date(NOW.getTime() - hours * HOUR)

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

function home(): TempHome {
  const h = tempHome('workstation-cleaner-jb-')
  cleanups.push(h.cleanup)
  return h
}

function put(path: string, hoursOld = 48, body = 'x'.repeat(100)): void {
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
  utimesSync(path, ago(hoursOld), ago(hoursOld))
}

const caches = (h: TempHome): string => join(h.home, 'Library', 'Caches', 'JetBrains')
const logs = (h: TempHome): string => join(h.home, 'Library', 'Logs', 'JetBrains')
const config = (h: TempHome): string => join(h.home, 'Library', 'Application Support', 'JetBrains')
const apps = (h: TempHome): string => join(h.home, 'Applications')

/** An app bundle in the home's `Applications`, for the version folder `version`. */
function install(h: TempHome, app: string, version: string, launcher = 'rustrover'): string {
  const bundle = join(apps(h), `${app}.app`)
  put(
    join(bundle, 'Contents', 'Resources', 'product-info.json'),
    48,
    JSON.stringify({
      name: app,
      dataDirectoryName: version,
      launch: [{ os: 'macOS', launcherPath: `../MacOS/${launcher}` }],
    }),
  )
  return bundle
}

/** A version folder with a file in both roots. */
function version(h: TempHome, name: string, hoursOld = 48): void {
  put(join(caches(h), name, 'caches', 'names.dat'), hoursOld)
  put(join(logs(h), name, 'idea.log'), hoursOld)
}

/** Two RustRover versions, the newer one installed, beside folders that are no version. */
function twoVersions(): TempHome {
  const h = home()
  install(h, 'RustRover', 'RustRover2026.1')
  version(h, 'RustRover2025.1')
  version(h, 'RustRover2026.1')
  put(join(caches(h), 'Toolbox', 'download', 'x'))
  put(join(caches(h), 'Daemon', 'x'))
  // A file among the applications is not an install, and does not stop the look.
  put(join(apps(h), '.DS_Store'))
  return h
}

/**
 * A `ps` that lists launchd and `rows`, children of launchd, as `pid ppid args`
 * lines, or fails with `rows`' message.
 */
const psOf = (rows: Array<{ pid: number; args: string }> | Error = []): CommandRunner => ({
  run: () =>
    rows instanceof Error
      ? { exitCode: 1, stdout: '', stderr: rows.message }
      : {
          exitCode: 0,
          stdout: [{ pid: 1, args: '/sbin/launchd' }, ...rows]
            .map((r) => `${r.pid} ${r.pid === 1 ? 0 : 1} ${r.args}\n`)
            .join(''),
          stderr: '',
        },
})

interface Make {
  ps?: CommandRunner
  options?: JetbrainsOptions
  /** The kit's budget clock. */
  clock?: () => number
  /** The clock idle time is read from. */
  now?: () => Date
}

/** The plugin on `h`, built through `definePlugin` as a plugin author's would be, so the core binds its kit. */
function make(h: TempHome, over: Make = {}): Plugin {
  const def = definePlugin({
    name: JETBRAINS_PLUGIN,
    api: PLUGIN_API,
    settings: z.strictObject({}),
    create: ({ kit, env }) =>
      jetbrainsPlugin(
        {
          env,
          platform: 'darwin',
          apps: [apps(h)],
          ...over.options,
        },
        kit,
      ),
  })
  return def.create({
    settings: {},
    env: h.env,
    kit: pluginKit(JETBRAINS_PLUGIN, {
      now: over.now ?? (() => NOW),
      clock: over.clock,
      ps: over.ps ?? psOf(),
    }),
  })
}

const ctx = (): Ctx => fakeContext({ cwd: '/' })

const ids = (cs: ReadonlyArray<{ id: string }>): string[] => cs.map((c) => c.id).sort()

/** The plugin's own objections, without the core's protest on log folders (`lost`). */
const ours = (s: { objections: readonly Objection[] }): Objection[] =>
  s.objections.filter((o) => o.by === JETBRAINS_PLUGIN)

describe('version folders', () => {
  test('with two versions and one installed, the other is proposed in both roots', async () => {
    const h = twoVersions()
    const s = await survey([make(h)], ctx())
    expect(s.warnings).toEqual([])
    expect(ids(s.candidates)).toEqual([
      `ide-version:${join(caches(h), 'RustRover2025.1')}`,
      `ide-version:${join(logs(h), 'RustRover2025.1')}`,
    ])
    const c = s.candidates.find((x) => x.path === join(caches(h), 'RustRover2025.1'))!
    expect(c).toMatchObject({
      kind: 'ide-version',
      owner: 'jetbrains',
      name: 'RustRover2025.1',
      costDescription: 'rebuild',
      evidence: { kind: 'ide-version', version: 'RustRover2025.1' },
    })
    expect(c.why).toBe(
      'no installed IDE uses RustRover2025.1; unchanged for 48 hours (threshold 24)',
    )
    expect(c.held).toBeUndefined()
    expect(c.bytes).toBeGreaterThan(0)
    expect(ours(s)).toEqual([])
  })

  test('a log folder is lost, not rebuilt, so it waits for a pick', async () => {
    const h = twoVersions()
    const s = await survey([make(h)], ctx())
    const log = s.candidates.find((x) => x.path === join(logs(h), 'RustRover2025.1'))!
    expect(log).toMatchObject({ costDescription: 'lost', held: true })
    expect(s.objections).toEqual([
      expect.objectContaining({
        by: 'workstation-cleaner',
        candidate: log.id,
        code: 'discard-user-data',
      }),
    ])
    const plugin = make(h)
    const picked = await clean(
      plan(await survey([plugin], ctx()), { pick: [log.id], allow: ['discard-user-data'] }),
      [plugin],
      ctx(),
    )
    expect(picked.steps.map((x) => x.result)).toEqual(['ok', 'ok'])
    expect(existsSync(log.path!)).toBe(false)
  })

  test('clean removes the uninstalled version and leaves the installed one and the rest', async () => {
    const h = twoVersions()
    const plugin = make(h)
    const receipt = await clean(plan(await survey([plugin], ctx())), [plugin], ctx())
    expect(receipt.status).toBe('complete')
    expect(receipt.steps.map((s) => s.result)).toEqual(['ok'])
    expect(existsSync(join(caches(h), 'RustRover2025.1'))).toBe(false)
    // Its logs are lost, so held until picked.
    expect(existsSync(join(logs(h), 'RustRover2025.1'))).toBe(true)
    for (const kept of ['RustRover2026.1', 'Toolbox', 'Daemon']) {
      expect(existsSync(join(caches(h), kept))).toBe(true)
    }
  })

  test('one changed within idleHours is held', async () => {
    const h = home()
    install(h, 'RustRover', 'RustRover2026.1')
    version(h, 'RustRover2025.1', 2)
    const [c] = (await survey([make(h)], ctx())).candidates
    expect(c).toMatchObject({ held: true })
    expect(c!.why).toContain('unchanged for 2 hours (threshold 24)')
    expect(
      (await survey([make(h, { options: { idleHours: 1 } })], ctx())).candidates[0]!.held,
    ).toBeUndefined()
  })

  test('an install the Toolbox lists outside the application folders counts; a record of a gone one does not', async () => {
    const h = home()
    version(h, 'WebStorm2025.1')
    version(h, 'CLion2025.1')
    const elsewhere = join(h.home, 'tools', 'WebStorm.app')
    put(
      join(elsewhere, 'Contents', 'Resources', 'product-info.json'),
      48,
      JSON.stringify({ dataDirectoryName: 'WebStorm2025.1' }),
    )
    put(
      join(config(h), 'Toolbox', 'state.json'),
      48,
      JSON.stringify({
        tools: [
          { toolId: 'WebStorm', installLocation: elsewhere },
          { toolId: 'CLion', installLocation: join(h.home, 'gone', 'CLion.app') },
        ],
      }),
    )
    const s = await survey([make(h)], ctx())
    expect(ids(s.candidates)).toEqual([
      `ide-version:${join(caches(h), 'CLion2025.1')}`,
      `ide-version:${join(logs(h), 'CLion2025.1')}`,
    ])
    expect(ours(s)).toEqual([])
  })

  test('an app bundle reached through a link is an install', async () => {
    const h = home()
    version(h, 'PyCharm2025.1')
    const real = install(h, 'PyCharm', 'PyCharm2025.1', 'pycharm')
    const moved = join(h.home, 'elsewhere', 'PyCharm.app')
    mkdirSync(dirname(moved))
    renameSync(real, moved)
    symlinkSync(moved, real)
    expect((await survey([make(h)], ctx())).candidates).toEqual([])
  })

  test('a Toolbox state or product-info.json that cannot be read refuses every version folder', async () => {
    const h = twoVersions()
    put(join(config(h), 'Toolbox', 'state.json'), 48, '{ not json')
    const s = await survey([make(h)], ctx())
    expect(s.candidates).toHaveLength(2)
    expect(ours(s)).toEqual([
      expect.objectContaining({ level: 'refuse', code: 'installs-unreadable' }),
      expect.objectContaining({ level: 'refuse', code: 'installs-unreadable' }),
    ])

    const other = twoVersions()
    put(join(apps(other), 'Broken.app', 'Contents', 'Resources', 'product-info.json'), 48, '{')
    const again = await survey([make(other)], ctx())
    expect(ours(again).map((o) => o.code)).toEqual(['installs-unreadable', 'installs-unreadable'])
    expect(ours(again)[0]!.reason).toContain('Broken.app')
  })

  test('the product running refuses its folders; the process table unread refuses too', async () => {
    const h = twoVersions()
    const busy = await survey(
      [
        make(h, {
          ps: psOf([{ pid: 7, args: '/Applications/RustRover.app/Contents/MacOS/rustrover' }]),
        }),
      ],
      ctx(),
    )
    expect(ours(busy)).toEqual([
      expect.objectContaining({
        code: 'live-process',
        reason: 'RustRover is running: rustrover (pid 7)',
      }),
      expect.objectContaining({ code: 'live-process' }),
    ])
    const other = await survey(
      [
        make(h, {
          ps: psOf([{ pid: 8, args: '/Applications/WebStorm.app/Contents/MacOS/webstorm' }]),
        }),
      ],
      ctx(),
    )
    expect(ours(other)).toEqual([])
    const unread = await survey([make(h, { ps: psOf(new Error('ps: not allowed')) })], ctx())
    expect(ours(unread).map((o) => o.code)).toEqual([
      'process-table-unreadable',
      'process-table-unreadable',
    ])
  })

  test('another app in the application folders, or one that cannot be looked into, refuses nothing', async () => {
    const h = twoVersions()
    put(
      join(apps(h), 'Android Studio.app', 'Contents', 'Resources', 'product-info.json'),
      48,
      JSON.stringify({ dataDirectoryName: 'AndroidStudio2024.1.2' }),
    )
    const locked = join(apps(h), 'Locked.app')
    mkdirSync(locked)
    chmodSync(locked, 0o000)
    cleanups.push(() => chmodSync(locked, 0o755))
    const s = await survey([make(h)], ctx())
    expect(s.candidates).toHaveLength(2)
    expect(ours(s)).toEqual([])
  })

  test('a Toolbox install that names no data folder refuses every version folder; one that names another folder does not', async () => {
    const h = twoVersions()
    const odd = join(h.home, 'tools', 'Odd.app')
    put(join(odd, 'product-info.json'), 48, JSON.stringify({ name: 'Odd' }))
    const state = join(config(h), 'Toolbox', 'state.json')
    put(state, 48, JSON.stringify({ tools: [{ installLocation: odd }] }))
    const s = await survey([make(h)], ctx())
    expect(ours(s).map((o) => o.code)).toEqual(['installs-unreadable', 'installs-unreadable'])

    // Its folder is no `<Product><year>.<n>`, so none the plugin looks into.
    const studio = join(h.home, 'tools', 'Android Studio.app')
    put(
      join(studio, 'Contents', 'Resources', 'product-info.json'),
      48,
      JSON.stringify({ dataDirectoryName: 'AndroidStudio2024.1.2' }),
    )
    put(state, 48, JSON.stringify({ tools: [{ installLocation: studio }] }))
    expect(ours(await survey([make(h)], ctx()))).toEqual([])
  })

  test('a Toolbox tool that is no IntelliJ-platform IDE refuses nothing; an IDE missing its product-info.json does', async () => {
    const h = twoVersions()
    const fleet = join(h.home, 'tools', 'Fleet.app')
    put(join(fleet, 'Contents', 'MacOS', 'Fleet'))
    const state = join(config(h), 'Toolbox', 'state.json')
    put(state, 48, JSON.stringify({ tools: [{ installLocation: fleet }] }))
    expect(ours(await survey([make(h)], ctx()))).toEqual([])

    const ide = join(h.home, 'tools', 'Half.app')
    put(join(ide, 'Contents', 'bin', 'idea.properties'))
    put(
      state,
      48,
      JSON.stringify({ tools: [{ installLocation: fleet }, { installLocation: ide }] }),
    )
    expect(ours(await survey([make(h)], ctx())).map((o) => o.code)).toEqual([
      'installs-unreadable',
      'installs-unreadable',
    ])
  })

  test('an IDE unpacked anywhere is an install when a desktop entry starts it', async () => {
    const h = twoVersions()
    const unpacked = join(h.home, 'tools', 'rustrover-251.1')
    put(
      join(unpacked, 'product-info.json'),
      48,
      JSON.stringify({ dataDirectoryName: 'RustRover2025.1' }),
    )
    const entries = join(h.home, 'applications')
    put(
      join(entries, 'jetbrains-rustrover.desktop'),
      48,
      `[Desktop Entry]\nName=RustRover\nExec="${unpacked}/bin/rustrover.sh" %u\n`,
    )
    put(join(entries, 'other.desktop'), 48, 'Exec=/elsewhere/bin/other\n')
    const s = await survey([make(h, { options: { desktop: [entries] } })], ctx())
    expect(s.candidates).toEqual([])
  })

  test("the home is the core's `ctx.home` when it is set", async () => {
    const h = twoVersions()
    const plugin = make(h, { options: { env: { HOME: join(h.home, 'not-it') } } })
    const s = await survey([plugin], fakeContext({ cwd: '/', home: h.home }))
    expect(s.roots).toEqual({ jetbrains: [caches(h), logs(h)] })
    expect(s.candidates).toHaveLength(2)
  })

  test('a snap install, `<name>/current/product-info.json`, is an install', async () => {
    const h = home()
    version(h, 'PyCharmCE2025.1')
    put(
      join(h.home, 'snap-root', 'pycharm-community', 'current', 'product-info.json'),
      48,
      JSON.stringify({ dataDirectoryName: 'PyCharmCE2025.1' }),
    )
    const s = await survey([make(h, { options: { apps: [join(h.home, 'snap-root')] } })], ctx())
    expect(s.candidates).toEqual([])
  })

  test('an IDE started through the Linux .sh launcher, as java, refuses its folders', async () => {
    const h = twoVersions()
    const s = await survey(
      [
        make(h, {
          ps: psOf([
            {
              pid: 7,
              args: '/opt/rustrover/jbr/bin/java -Djb.vmOptionsFile=/opt/rustrover/bin/rustrover64.vmoptions -Didea.paths.selector=RustRover2025.1 com.intellij.idea.Main',
            },
          ]),
        }),
      ],
      ctx(),
    )
    expect(ours(s).map((o) => o.code)).toEqual(['live-process', 'live-process'])
  })

  test('delete refuses a version folder used again since it was surveyed', async () => {
    const h = twoVersions()
    const plugin = make(h)
    const s = await survey([plugin], ctx())
    const c = s.candidates.find((x) => x.path === join(caches(h), 'RustRover2025.1'))!
    put(join(c.path!, 'caches', 'fresh.dat'), 1)
    await expect((async () => plugin.delete!(c, ctx()))()).rejects.toThrow('is no longer idle')
    expect(existsSync(c.path!)).toBe(true)
    const receipt = await clean(plan(s), [plugin], ctx())
    expect(receipt.dropped).toEqual(
      expect.arrayContaining([expect.objectContaining({ id: c.id, reason: 'changed' })]),
    )
    expect(existsSync(c.path!)).toBe(true)
  })

  test('delete refuses a version folder whose idle time it cannot measure now', async () => {
    const h = twoVersions()
    let t = 0
    let slow = false
    const plugin = make(h, { clock: () => (slow ? (t += 60_000) : t) })
    const s = await survey([plugin], ctx())
    const c = s.candidates.find((x) => x.path === join(caches(h), 'RustRover2025.1'))!
    expect(c.unmeasured).toBeUndefined()
    slow = true
    await expect((async () => plugin.delete!(c, ctx()))()).rejects.toThrow(
      'could not be measured idle',
    )
    expect(existsSync(c.path!)).toBe(true)
  })

  test('a running JetBrains Client refuses its folders, whichever launcher it has', async () => {
    const h = home()
    version(h, 'JetBrainsClient2024.3')
    const dist = '/Users/u/Library/Caches/JetBrains/JetBrainsClientDist/JetBrainsClient-243.1'
    for (const args of [
      `${dist}/JetBrains Client.app/Contents/MacOS/jetbrains_client thinClient tcp://127.0.0.1:1`,
      '/home/u/dist/jbr/bin/java -Djb.vmOptionsFile=/home/u/dist/bin/jetbrains_client64.vmoptions com.intellij.idea.Main',
      '/bin/sh /home/u/dist/bin/cwm_guest.sh thinClient',
      '/home/u/dist/bin/intellij_client64',
    ]) {
      const s = await survey([make(h, { ps: psOf([{ pid: 7, args }]) })], ctx())
      expect(ours(s).map((o) => o.code)).toEqual(['live-process', 'live-process'])
    }
  })

  test('delete sees an install that came back since the survey', async () => {
    const h = twoVersions()
    const plugin = make(h)
    const s = await survey([plugin], ctx())
    const c = s.candidates.find((x) => x.path === join(caches(h), 'RustRover2025.1'))!
    install(h, 'RustRover Old', 'RustRover2025.1')
    await expect((async () => plugin.delete!(c, ctx()))()).rejects.toThrow(
      'is no longer a candidate',
    )
    expect(existsSync(c.path!)).toBe(true)
  })

  test('one picked while held still runs once it is idle, and one that was idle and is held now does not', async () => {
    const h = home()
    install(h, 'RustRover', 'RustRover2026.1')
    put(join(caches(h), 'RustRover2025.1', 'x'), 23.9)
    let now = NOW
    const plugin = make(h, { now: () => now })
    const s = await survey([plugin], ctx())
    const c = s.candidates[0]!
    expect(c.held).toBe(true)
    now = ago(-0.2)
    const receipt = await clean(plan(s, { pick: [c.id] }), [plugin], ctx())
    expect(receipt.dropped).toEqual([])
    expect(receipt.steps.map((x) => x.result)).toEqual(['ok'])
    expect(existsSync(c.path!)).toBe(false)

    put(join(caches(h), 'RustRover2025.1', 'x'), 48)
    const idle = await survey([plugin], ctx())
    put(join(caches(h), 'RustRover2025.1', 'fresh'), 1)
    const again = await clean(plan(idle, { pick: [c.id] }), [plugin], ctx())
    expect(again.dropped).toEqual([expect.objectContaining({ id: c.id, reason: 'changed' })])
    expect(existsSync(c.path!)).toBe(true)
  })

  test('discover stops at its limit between folders', async () => {
    const h = twoVersions()
    const stop = new AbortController()
    setTimeout(() => stop.abort(new Error('past the limit')), 0)
    await expect(
      (async () => make(h).discover!({ ...ctx(), signal: stop.signal }))(),
    ).rejects.toThrow('past the limit')
  })

  test('a delete past its limit removes nothing', async () => {
    const h = twoVersions()
    const plugin = make(h)
    const c = (await survey([plugin], ctx())).candidates.find(
      (x) => x.path === join(caches(h), 'RustRover2025.1'),
    )!
    const stop = new AbortController()
    setTimeout(() => stop.abort(new Error('past the limit')), 0)
    await expect(
      (async () => plugin.delete!(c, { ...ctx(), signal: stop.signal }))(),
    ).rejects.toThrow('past the limit')
    expect(existsSync(c.path!)).toBe(true)
  })

  test('delete of one already gone is not a failure', async () => {
    const h = twoVersions()
    const plugin = make(h)
    const c = (await survey([plugin], ctx())).candidates[0]!
    renameSync(c.path!, join(h.home, 'moved'))
    expect(await plugin.delete!(c, ctx())).toEqual({
      text: `already gone: ${c.path}`,
      outcome: 'already-gone',
    })
  })

  test('built directly with jetbrainsPlugin, its kit is still bound by the core', async () => {
    const h = twoVersions()
    const plugin = exportedPlugin(
      { env: h.env, platform: 'darwin', apps: [apps(h)] },
      pluginKit(JETBRAINS_PLUGIN, { now: () => NOW, ps: psOf() }),
    )
    const receipt = await clean(plan(await survey([plugin], ctx())), [plugin], ctx())
    expect(receipt.steps.map((x) => x.result)).toEqual(['ok'])
  })

  test('with no install at all, a product the table does not know is watched by its lowercased name', async () => {
    const h = home()
    version(h, 'Fleetish2025.1')
    const s = await survey([make(h, { ps: psOf([{ pid: 9, args: 'fleetish --wait' }]) })], ctx())
    expect(ours(s).map((o) => o.code)).toEqual(['live-process', 'live-process'])
  })
})

/** An installed version whose recent projects are `live` (there) and `gone` (not). */
function withProjects(): { h: TempHome; projects: string; live: string; gone: string } {
  const h = home()
  install(h, 'RustRover', 'RustRover2026.1')
  version(h, 'RustRover2026.1')
  const live = join(h.home, 'dev', 'live')
  const gone = join(h.home, 'dev', 'old.app', 'gone')
  mkdirSync(live, { recursive: true })
  put(
    join(config(h), 'RustRover2026.1', 'options', 'recentProjects.xml'),
    48,
    [
      '<application><component name="RecentProjectsManager"><option name="additionalInfo"><map>',
      '<entry key="$USER_HOME$/dev/live"><value /></entry>',
      `<entry key="${gone}"><value /></entry>`,
      '</map></option></component></application>',
    ].join('\n'),
  )
  const projects = join(caches(h), 'RustRover2026.1', 'projects')
  put(join(projects, `live.${javaHashHex(live)}`, 'cache-state.xml'))
  put(join(projects, `gone.${javaHashHex(gone)}`, 'cache-state.xml'))
  put(join(projects, 'light-edit.2de7021a', 'x'))
  put(join(projects, 'unknown.12345678', 'x'))
  return { h, projects, live, gone }
}

describe('project caches', () => {
  test("a project cache's hash is Java's hashCode of the project's path", () => {
    expect(javaHashHex('/Users/sksizer2/dev/repos/sksizer/cities')).toBe('bddd74e7')
  })

  test('inside an installed version, only the cache of a gone recent project is proposed', async () => {
    const { h, projects, gone } = withProjects()
    const s = await survey([make(h)], ctx())
    const path = join(projects, `gone.${javaHashHex(gone)}`)
    expect(s.candidates).toEqual([
      expect.objectContaining({
        id: `project-cache:${path}`,
        kind: 'project-cache',
        costDescription: 'rebuild',
        why: `RustRover2026.1's cache for ${gone}, which is gone; unchanged for 48 hours (threshold 24)`,
        evidence: { kind: 'project-cache', path, version: 'RustRover2026.1', project: gone },
      }),
    ])
    expect(s.candidates[0]!.held).toBeUndefined()

    const receipt = await clean(plan(s), [make(h)], ctx())
    expect(receipt.steps.map((x) => x.result)).toEqual(['ok'])
    expect(existsSync(path)).toBe(false)
    expect(existsSync(join(projects, 'unknown.12345678'))).toBe(true)
  })

  test("a gone project's cache used within idleHours is held, as the project may be back soon", async () => {
    const { h, projects, gone } = withProjects()
    const path = join(projects, `gone.${javaHashHex(gone)}`)
    put(join(path, 'cache-state.xml'), 1)
    const s = await survey([make(h)], ctx())
    expect(s.candidates).toEqual([expect.objectContaining({ path, held: true })])
  })

  test('$USER_HOME$ stands for HOME as typed: a trailing slash and a `$` in it change nothing', async () => {
    const h = tempHome("workstation-cleaner-jb-$&$'-")
    cleanups.push(h.cleanup)
    install(h, 'RustRover', 'RustRover2026.1')
    version(h, 'RustRover2026.1')
    const gone = join(h.home, 'dev', 'gone')
    put(
      join(config(h), 'RustRover2026.1', 'options', 'recentProjects.xml'),
      48,
      '<map><entry key="$USER_HOME$/dev/gone" /></map>',
    )
    const path = join(caches(h), 'RustRover2026.1', 'projects', `gone.${javaHashHex(gone)}`)
    put(join(path, 'x'))
    const s = await survey([make({ ...h, env: { HOME: `${h.home}/` } })], ctx())
    expect(s.candidates).toEqual([
      expect.objectContaining({
        id: `project-cache:${path}`,
        evidence: expect.objectContaining({ project: gone }),
      }),
    ])
  })

  test('a project on a volume that is not mounted is not known to be gone', async () => {
    const { h, projects } = withProjects()
    const offline = '/Volumes/workstation-cleaner-not-mounted/proj'
    const xml = join(config(h), 'RustRover2026.1', 'options', 'recentProjects.xml')
    writeFileSync(xml, `<map><entry key="${offline}" /></map>`)
    put(join(projects, `proj.${javaHashHex(offline)}`, 'x'))
    expect((await survey([make(h)], ctx())).candidates).toEqual([])
  })

  test('under a mount folder, a missing project is gone only when its volume is mounted', () => {
    const disk = (existing: Record<string, number>) => ({
      present: (p: string) => p in existing,
      device: (p: string) => existing[p],
    })
    // An unmounted share leaves its empty mount point on the root's device.
    const unmounted = disk({ '/': 1, '/mnt': 1, '/mnt/nas': 1 })
    expect(gone('/mnt/nas/proj', unmounted)).toBe(false)
    expect(gone('/media/alice/USB/proj', disk({ '/': 1, '/media': 1, '/media/alice': 1 }))).toBe(
      false,
    )
    expect(gone('/Volumes/Ext/proj', disk({ '/': 1, '/Volumes': 1 }))).toBe(false)
    expect(gone('/mnt/nas/proj', disk({ '/': 1, '/mnt': 1, '/mnt/nas': 2 }))).toBe(true)
    expect(gone('/home/me/proj', disk({ '/': 1, '/home': 1, '/home/me': 1 }))).toBe(true)
    expect(gone('/nowhere/proj', disk({ '/': 1 }))).toBe(false)
    // The mount folder itself missing, as `/run/media` before the first drive is plugged in.
    expect(gone('/run/media/alice/USB/proj', disk({ '/': 1, '/run': 1 }))).toBe(false)
    // An autofs share that is down.
    expect(gone('/net/nas/proj', disk({ '/': 1, '/net': 2 }))).toBe(false)
  })

  test('the walk up stops at the root, even when the root reads as missing', () => {
    let looks = 0
    const nothing = {
      present: () => {
        if (++looks > 100) throw new Error('walked past the root')
        return false
      },
      device: () => undefined,
    }
    expect(gone('/a/b', nothing)).toBe(false)
  })
})

describe('refusing a folder outside', () => {
  test('a candidate moved outside behind a symlink is refused by delete and left as it was', async () => {
    const h = twoVersions()
    const plugin = make(h)
    const s = await survey([plugin], ctx())
    const c = s.candidates.find((x) => x.path === join(caches(h), 'RustRover2025.1'))!
    const outside = join(home().home, 'moved')
    renameSync(c.path!, outside)
    symlinkSync(outside, c.path!)

    await expect((async () => plugin.delete!(c, ctx()))()).rejects.toThrow(
      'is no longer a candidate',
    )
    expect(readFileSync(join(outside, 'caches', 'names.dat'), 'utf8')).toBe('x'.repeat(100))

    const receipt = await clean(plan(s), [plugin], ctx())
    expect(existsSync(join(outside, 'caches', 'names.dat'))).toBe(true)
    expect(receipt.dropped).toEqual(expect.arrayContaining([expect.objectContaining({ id: c.id })]))
  })

  test('a projects folder that is a link out of the version is not looked into', async () => {
    const { h, projects } = withProjects()
    const outside = join(home().home, 'projects')
    renameSync(projects, outside)
    symlinkSync(outside, projects)
    expect((await survey([make(h)], ctx())).candidates).toEqual([])
  })
})

describe('detection and roots', () => {
  test('without a JetBrains cache or log folder it drops out', async () => {
    const h = home()
    install(h, 'RustRover', 'RustRover2026.1')
    expect((await survey([make(h)], ctx())).plugins).toEqual([])
  })

  test('on Linux the root is the XDG cache folder, and Toolbox apps are installs', async () => {
    const h = home()
    const cache = join(h.home, 'xdg-cache')
    put(join(cache, 'JetBrains', 'GoLand2025.1', 'x'))
    put(join(cache, 'JetBrains', 'GoLand2024.3', 'x'))
    put(
      join(
        h.home,
        '.local',
        'share',
        'JetBrains',
        'Toolbox',
        'apps',
        'goland',
        'product-info.json',
      ),
      48,
      JSON.stringify({
        dataDirectoryName: 'GoLand2025.1',
        launch: [{ launcherPath: 'bin/goland' }],
      }),
    )
    const plugin = make(h, {
      options: {
        platform: 'linux',
        apps: undefined,
        env: { HOME: h.home, XDG_CACHE_HOME: cache },
      },
    })
    const s = await survey([plugin], ctx())
    expect(s.roots).toEqual({ jetbrains: [join(cache, 'JetBrains')] })
    expect(ids(s.candidates)).toEqual([`ide-version:${join(cache, 'JetBrains', 'GoLand2024.3')}`])
  })

  test('on Linux, an IDE unpacked into the home or a folder beside it is an install', async () => {
    const h = home()
    const cache = join(h.home, 'xdg-cache')
    for (const v of ['GoLand2025.1', 'GoLand2024.3', 'GoLand2024.2']) {
      put(join(cache, 'JetBrains', v, 'x'))
    }
    const unpacked = (dir: string, v: string): void =>
      put(join(dir, 'product-info.json'), 48, JSON.stringify({ dataDirectoryName: v }))
    unpacked(join(h.home, 'GoLand-2025.1'), 'GoLand2025.1')
    unpacked(join(h.home, 'tools', 'GoLand-2024.3'), 'GoLand2024.3')
    const plugin = make(h, {
      options: {
        platform: 'linux',
        apps: undefined,
        env: { HOME: h.home, XDG_CACHE_HOME: cache },
      },
    })
    const s = await survey([plugin], ctx())
    expect(ids(s.candidates)).toEqual([`ide-version:${join(cache, 'JetBrains', 'GoLand2024.2')}`])
  })

  test('with HOME empty and no home given, it has no roots and drops out', async () => {
    const h = twoVersions()
    for (const platform of ['darwin', 'linux'] as const) {
      const plugin = make(h, { options: { platform, env: { HOME: '' } } })
      expect(await plugin.roots!(ctx()), platform).toEqual([])
      expect(await plugin.detect(ctx()), platform).toBe(false)
    }
  })

  test("on Linux, for a home other than HOME's, the XDG folders are that home's defaults", async () => {
    const h = home()
    const other = home()
    const cache = join(other.home, 'xdg-cache')
    put(join(cache, 'JetBrains', 'RustRover2020.1', 'x'))
    const plugin = make(h, {
      options: {
        platform: 'linux',
        apps: undefined,
        env: { HOME: other.home, XDG_CACHE_HOME: cache },
      },
    })
    const at = fakeContext({ cwd: '/', home: h.home })
    expect(await plugin.roots!(at)).toEqual([join(h.home, '.cache', 'JetBrains')])
    // HOME's own home still reads them.
    const own = fakeContext({ cwd: '/', home: other.home })
    expect(await plugin.roots!(own)).toEqual([join(cache, 'JetBrains')])
  })

  test("on Linux, under a throwaway HOME, an XDG folder outside it is not read; the account's own home reads it", async () => {
    const h = home()
    // The real home's cache, which a throwaway HOME inherits.
    const real = home()
    const cache = join(real.home, '.cache')
    put(join(cache, 'JetBrains', 'RustRover2020.1', 'x'))
    const plugin = make(h, {
      options: { platform: 'linux', apps: undefined, env: { HOME: h.home, XDG_CACHE_HOME: cache } },
    })
    const away = fakeContext({ cwd: '/', accountHome: real.home })
    expect(await plugin.roots!(away)).toEqual([join(h.home, '.cache', 'JetBrains')])
    const own = fakeContext({ cwd: '/', accountHome: h.home })
    expect(await plugin.roots!(own)).toEqual([join(cache, 'JetBrains')])
  })

  test('on another platform it has no roots and drops out', async () => {
    const h = twoVersions()
    const s = await survey([make(h, { options: { platform: 'win32' } })], ctx())
    expect(s.plugins).toEqual([])
  })
})

describe('explanations', () => {
  test('the legend covers every code it raises, and each objection carries an explanation', async () => {
    const h = twoVersions()
    const all = [
      ...ours(
        await survey(
          [
            make(h, {
              ps: psOf([{ pid: 7, args: '/Applications/RustRover.app/Contents/MacOS/rustrover' }]),
            }),
          ],
          ctx(),
        ),
      ),
      ...ours(await survey([make(h, { ps: psOf(new Error('ps: not allowed')) })], ctx())),
    ]
    put(join(config(h), 'Toolbox', 'state.json'), 48, '{ not json')
    all.push(...ours(await survey([make(h)], ctx())))
    expect(new Set(all.map((o) => o.code))).toEqual(
      new Set(['live-process', 'process-table-unreadable', 'installs-unreadable']),
    )
    for (const o of all) {
      expect(JETBRAINS_LEGEND[o.code], o.code).toBeDefined()
      expect(o.explain).toMatchObject({ title: JETBRAINS_LEGEND[o.code]!.title, why: o.reason })
    }
    expect(all.find((o) => o.code === 'live-process')!.explain!.todo?.[0]?.text).toBe(
      'Quit RustRover, then sweep again',
    )
  })

  test('a held folder carries why and the pick that runs it; a log folder says what is lost', async () => {
    const h = home()
    install(h, 'RustRover', 'RustRover2026.1')
    version(h, 'RustRover2025.1', 2)
    version(h, 'RustRover2024.1', 48)
    const s = await survey([make(h)], ctx())
    const recent = s.candidates.find((c) => c.path === join(caches(h), 'RustRover2025.1'))!
    expect(recent.heldBecause).toMatchObject({
      title: JETBRAINS_LEGEND['held:recent']!.title,
      why: recent.why,
      todo: expect.arrayContaining([expect.objectContaining({ flag: `--pick ${recent.id}` })]),
    })
    const log = s.candidates.find((c) => c.path === join(logs(h), 'RustRover2024.1'))!
    expect(log.heldBecause).toMatchObject({
      title: JETBRAINS_LEGEND['held:logs']!.title,
      todo: [expect.objectContaining({ flag: `--pick ${log.id} --allow discard-user-data` })],
    })
    // One idle and rebuilt is not held, so it has no reason to be.
    const idle = s.candidates.find((c) => c.path === join(caches(h), 'RustRover2024.1'))!
    expect(idle.heldBecause).toBeUndefined()
  })
})

describe('the contract suite', () => {
  test('jetbrains keeps the contract, with a version folder and a project cache', async () => {
    const h = twoVersions()
    const gone = join(h.home, 'dev', 'gone')
    put(
      join(config(h), 'RustRover2026.1', 'options', 'recentProjects.xml'),
      48,
      `<map><entry key="${gone}" /></map>`,
    )
    put(join(caches(h), 'RustRover2026.1', 'projects', `gone.${javaHashHex(gone)}`, 'x'))
    expect(await contractSuite(make(h), ctx())).toEqual([])
    expect(existsSync(join(caches(h), 'RustRover2025.1'))).toBe(true)
  })

  test('jetbrains imports nothing private of workstation-cleaner', () => {
    const src = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'jetbrains.ts')
    const imports = [
      ...readFileSync(src, 'utf8').matchAll(/^(?:import|\}) .*from '([^']+)'$/gm),
    ].map((m) => m[1]!)
    expect(imports.filter((i) => i.startsWith('.')).sort()).toEqual([
      './explain.ts',
      './helpers.ts',
      './kit.ts',
      './types.ts',
    ])
    expect(imports.filter((i) => i.startsWith('@osdlc/'))).toEqual([])
  })
})
