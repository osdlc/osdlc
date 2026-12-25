/**
 * Ctrl-C reaches the probes. system-model runs each probe in its own process
 * group, so the terminal's SIGINT goes to wayfinder only. wayfinder must kill
 * the probe groups when it is signalled, or a wedged probe outlives it with
 * no deadline. What a runner answers once its tool is killed is partial, so
 * wayfinder must not store it or save it as the last listing.
 */

import { chmod, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { constants, tmpdir } from 'node:os'
import { join, sep } from 'node:path'

import { afterAll, describe, expect, test } from 'vitest'

import { spawnRunnerAsync } from '@osdlc/command-seam'

const CLI = join(import.meta.dirname, '../src/cli.ts')
const dirs: string[] = []
const started: number[] = []
afterAll(async () => {
  // A failed case leaves its probe running.
  for (const pid of started) if (alive(pid)) process.kill(pid, 'SIGKILL')
  await Promise.all(dirs.map((d) => rm(d, { recursive: true, force: true })))
})

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function until(check: () => Promise<boolean> | boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms
  while (Date.now() < deadline) {
    if (await check()) return true
    await new Promise((r) => setTimeout(r, 50))
  }
  return false
}

/** The text of each JSON file under `dir`, by its path there, sorted. */
async function cachedFiles(dir: string): Promise<Record<string, string>> {
  const paths = (await readdir(dir, { recursive: true })).filter((p) => p.endsWith('.json')).sort()
  const texts = await Promise.all(paths.map((path) => readFile(join(dir, path), 'utf-8')))
  return Object.fromEntries(paths.map((path, i) => [path, texts[i]!]))
}

/** The first and last lines of a probe that dies of the signal. */
const HANGS = [':', 'sleep 44'] as const
/** And of one that catches it and exits by itself, as a JVM does. */
const TRAPS = ["trap 'exit 143' TERM", 'wait'] as const

describe.skipIf(process.platform === 'win32')('signals', () => {
  test.each([
    ['SIGINT', 'dies of it', HANGS],
    ['SIGTERM', 'dies of it', HANGS],
    ['SIGHUP', 'dies of it', HANGS],
    ['SIGINT', 'exits by itself', TRAPS],
  ] as const)(
    '%s stops a slow probe that %s and the processes it started, and leaves the cache as it was',
    async (signal, _how, [first, last]) => {
      const base = await mkdtemp(join(tmpdir(), 'way-signals-'))
      dirs.push(base)
      const repo = join(base, 'repo')
      const bin = join(base, 'bin')
      const pids = join(base, 'pids')
      await mkdir(repo)
      await mkdir(bin)
      await writeFile(join(repo, 'justfile'), 'build:\n    echo hi\n')
      const env = {
        PATH: `${bin}:/usr/bin:/bin`,
        HOME: base,
        XDG_CONFIG_HOME: join(base, 'config'),
        XDG_STATE_HOME: join(base, 'state'),
        XDG_CACHE_HOME: join(base, 'cache'),
      }
      const args = [CLI, '--json', '--exec', '--only', 'just', '-C', repo]
      // A complete run first: its stored answer and its listing must stay.
      const dump = JSON.stringify({ recipes: { build: { name: 'build', doc: 'Builds it' } } })
      await writeFile(join(bin, 'just'), `#!/bin/sh\necho '${dump}'\n`)
      await chmod(join(bin, 'just'), 0o755)
      await spawnRunnerAsync(process.execPath).run(args, { cwd: base, env, timeoutMs: 30_000 })
      const before = await cachedFiles(join(base, 'cache'))
      expect(Object.keys(before).map((path) => path.split(sep)[1])).toEqual(['reports', 'views'])
      for (const text of Object.values(before)) expect(text).toContain('Builds it')

      // A probe that forks and then hangs, writing its own pid and its child's.
      await writeFile(
        join(bin, 'just'),
        `#!/bin/sh\n${first}\nsleep 45 &\necho $$ $! > '${pids}'\n${last}\n`,
      )

      let wayPid = 0
      const run = spawnRunnerAsync(process.execPath).run(args, {
        cwd: base,
        env,
        timeoutMs: 30_000,
        onSpawn: (pid) => {
          wayPid = pid
        },
      })
      const ready = await until(async () => {
        try {
          return (await readFile(pids, 'utf-8')).trim().split(' ').length === 2
        } catch {
          return false
        }
      }, 15_000)
      expect(ready).toBe(true)
      const probe = (await readFile(pids, 'utf-8')).trim().split(' ').map(Number)
      started.push(...probe)

      process.kill(wayPid, signal)
      const res = await run
      expect(res.reason).toBeUndefined()
      // 128 + the signal: 130 for SIGINT, 143 for SIGTERM, 129 for SIGHUP.
      expect(res.exitCode).toBe(128 + constants.signals[signal])
      expect(await until(() => probe.every((p) => !alive(p)), 5_000)).toBe(true)
      expect(await cachedFiles(join(base, 'cache'))).toEqual(before)
    },
    40_000,
  )
})
