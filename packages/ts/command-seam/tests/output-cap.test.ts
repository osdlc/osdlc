/**
 * `maxOutputBytes`: the per-stream output cap. The async runner is checked
 * here on real pipes. The sync runner's cap is checked in `pipe-path.test.ts`,
 * in a child with `NODE_ENV` removed, since under `bun test` the sync runner
 * captures through files and has no cap.
 *
 * POSIX-only (`sh`, `head`, `tr`, `printf`).
 */

import { readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { describe, expect, test } from 'vitest'

import { spawnRunner, spawnRunnerAsync } from '../src/index.ts'
import { utf8Prefix } from '../src/sync.ts'
import { gone, reap } from './support/procs.ts'

const CWD = process.cwd()
const sh = spawnRunnerAsync('sh')
const xs = (n: number) => `head -c ${n} /dev/zero | tr '\\0' x`
/** `n` zeros from the shell's own `printf`, with no process to start. */
const zeros = (n: number) => `printf '%0${n}d' 0`
/**
 * Run `cmd` in the background once the shell itself is gone and reaped, so
 * its output lands inside the 250 ms exit grace without a fixed sleep that a
 * slow runner can push past it. Pass a shell builtin: the loop and the write
 * start no process after the shell's exit, which is the part that can run
 * late on a slow runner.
 */
const afterExit = (cmd: string) => `p=$$; (while kill -0 $p 2>/dev/null; do :; done; ${cmd}) &`

/**
 * Block until `pid` has ended. As `onSpawn`, it holds the event loop until the
 * child is gone, so the runner reads its output only after that. What the
 * child writes must fit the pipe.
 */
const untilZombie = (pid: number): void => {
  const end = performance.now() + 5_000
  while (performance.now() < end) {
    const ps = spawnRunner('ps').run(['-o', 'stat=', '-p', String(pid)], { cwd: CWD })
    if (ps.stdout.trim().startsWith('Z')) return
  }
  throw new Error(`${pid} is still running`)
}

describe('spawnRunnerAsync maxOutputBytes', () => {
  test('passing the cap on stdout kills the child and keeps the first bytes', async () => {
    const r = await sh.run(['-c', `${xs(100_000)}; exec sleep 10`], {
      cwd: CWD,
      maxOutputBytes: 1000,
    })
    expect(r).toMatchObject({ exitCode: 1, neverExited: true, reason: 'output' })
    expect(r.stdout).toBe('x'.repeat(1000))
    expect(r.error).toBe('stdout passed maxOutputBytes (1000 bytes)')
  }, 10_000)

  test('the cap applies to stderr on its own', async () => {
    const r = await sh.run(['-c', `${xs(10)}; ${xs(5000)} >&2; exec sleep 10`], {
      cwd: CWD,
      maxOutputBytes: 100,
    })
    expect(r).toMatchObject({ neverExited: true, reason: 'output', stdout: 'x'.repeat(10) })
    expect(r.stderr).toBe('x'.repeat(100))
    expect(r.error).toBe('stderr passed maxOutputBytes (100 bytes)')
  }, 10_000)

  test('the cut falls on a character boundary', async () => {
    // '€' is 3 bytes: a 100-byte cap fits 33 of them, and the 34th is dropped whole.
    const r = await sh.run(['-c', `i=0; while [ $i -lt 200 ]; do printf '€'; i=$((i+1)); done`], {
      cwd: CWD,
      maxOutputBytes: 100,
    })
    expect(r.stdout).toBe('€'.repeat(33))
    expect(r.reason === 'output' || r.outputIncomplete === true).toBe(true)
  }, 10_000)

  // POSIX only: Windows has no signals.
  test.skipIf(process.platform === 'win32')(
    'a child that dies of its own signal before the kill lands keeps that reason',
    async () => {
      const r = await sh.run(['-c', `${zeros(50)}; kill -TERM $$`], {
        cwd: CWD,
        maxOutputBytes: 10,
        onSpawn: untilZombie,
      })
      expect(r).toMatchObject({ neverExited: true, reason: 'signal', signal: 'SIGTERM' })
      expect(r.stdout).toBe('0'.repeat(10))
    },
    10_000,
  )

  // POSIX only: a Windows child may still be running when the kill lands.
  test.skipIf(process.platform === 'win32')(
    'a child that exits before the kill lands keeps its exit code, as on the sync runner',
    async () => {
      const r = await sh.run(['-c', `${zeros(50)}; exit 7`], {
        cwd: CWD,
        maxOutputBytes: 10,
        onSpawn: untilZombie,
      })
      expect(r).toEqual({
        exitCode: 7,
        outputIncomplete: true,
        stdout: '0'.repeat(10),
        stderr: '',
        error: 'stdout passed maxOutputBytes (10 bytes)',
      })
    },
    10_000,
  )

  // POSIX only: the test times its writes with `kill -0 $$`, which Git for Windows `sh` does not support the same way.
  test.skipIf(process.platform === 'win32')(
    'passing the cap after the child exited keeps its exit code',
    async () => {
      // The child exits at once; a process it started floods stdout during the
      // exit grace, as soon as the child is gone.
      const r = await sh.run(['-c', `${afterExit(zeros(5000))}\nexit 0`], {
        cwd: CWD,
        maxOutputBytes: 100,
      })
      expect(r).toMatchObject({ exitCode: 0, outputIncomplete: true, stdout: '0'.repeat(100) })
      expect(r.neverExited).toBeUndefined()
      expect(r.reason).toBeUndefined()
      expect(r.error).toBe('stdout passed maxOutputBytes (100 bytes)')
    },
    10_000,
  )

  // POSIX only: the test times its writes with `kill -0 $$`, which Git for Windows `sh` does not support the same way.
  test.skipIf(process.platform === 'win32')(
    'a child killed by a signal keeps that reason when output then passes the cap',
    async () => {
      const r = await sh.run(['-c', `${afterExit(zeros(5000))}\nkill -9 $$`], {
        cwd: CWD,
        maxOutputBytes: 100,
      })
      expect(r).toMatchObject({ neverExited: true, reason: 'signal', signal: 'SIGKILL' })
      expect(r.outputIncomplete).toBeUndefined()
      // The cap fired: without these, a writer that missed the exit grace would pass too.
      expect(r.error).toBe('stdout passed maxOutputBytes (100 bytes)')
      expect(r.stdout).toBe('0'.repeat(100))
    },
    10_000,
  )

  test('output at or under the cap is untouched', async () => {
    const r = await sh.run(['-c', xs(1000)], { cwd: CWD, maxOutputBytes: 1000 })
    expect(r).toEqual({ exitCode: 0, stdout: 'x'.repeat(1000), stderr: '' })
  })

  // POSIX only: `processGroup` is POSIX only.
  test.skipIf(process.platform === 'win32')(
    'with processGroup, the whole group is killed',
    async () => {
      const pidFile = join(tmpdir(), `seam-cap-pid-${process.pid}`)
      let pid = 0
      try {
        const r = await sh.run(['-c', `sleep 30 & echo $! > "${pidFile}"; ${xs(5000)}; wait`], {
          cwd: CWD,
          maxOutputBytes: 100,
          processGroup: true,
        })
        pid = Number(readFileSync(pidFile, 'utf8').trim())
        expect(r.reason).toBe('output')
        expect(await gone(pid)).toBe(true)
      } finally {
        reap(pid)
        rmSync(pidFile, { force: true })
      }
    },
    10_000,
  )

  test('Infinity is no cap, and a fraction rounds up', async () => {
    expect(
      (await sh.run(['-c', xs(5000)], { cwd: CWD, maxOutputBytes: Infinity })).stdout,
    ).toHaveLength(5000)
    const r = await sh.run(['-c', `${xs(100)}; exec sleep 10`], { cwd: CWD, maxOutputBytes: 9.2 })
    expect(r.stdout).toBe('x'.repeat(10))
  }, 10_000)

  test('an invalid cap rejects before spawning', async () => {
    for (const bad of [0, -1, Number.NaN]) {
      await expect(sh.run(['-c', 'true'], { cwd: CWD, maxOutputBytes: bad })).rejects.toThrow(
        RangeError,
      )
    }
    const notANumber = '10' as unknown as number
    await expect(sh.run(['-c', 'true'], { cwd: CWD, maxOutputBytes: notANumber })).rejects.toThrow(
      TypeError,
    )
  })
})

describe('spawnRunner maxOutputBytes', () => {
  test('an invalid cap throws, on the bun test path too', () => {
    expect(() => spawnRunner('sh').run(['-c', 'true'], { cwd: CWD, maxOutputBytes: 0 })).toThrow(
      RangeError,
    )
  })
})

describe('utf8Prefix', () => {
  const cut = (buf: Buffer, max: number) => utf8Prefix(buf, max)

  test('a buffer within the cap is returned whole', () => {
    expect(cut(Buffer.from('abc'), 3).toString()).toBe('abc')
    expect(cut(Buffer.from('abc'), 5).toString()).toBe('abc')
  })

  test('a cut on a character boundary is kept', () => {
    expect(cut(Buffer.from('a€b'), 4).toString()).toBe('a€')
    expect(cut(Buffer.from('é€'), 2).toString()).toBe('é')
  })

  test('a cut inside a 2-, 3- or 4-byte character drops that character', () => {
    expect(cut(Buffer.from('é'), 1)).toHaveLength(0)
    expect(cut(Buffer.from('a€'), 2).toString()).toBe('a')
    expect(cut(Buffer.from('a€'), 3).toString()).toBe('a')
    expect(cut(Buffer.from('😀'), 3)).toHaveLength(0)
    expect(cut(Buffer.from('x😀'), 4).toString()).toBe('x')
  })

  test('a run of stray continuation bytes is cut at the cap, not trimmed', () => {
    expect(cut(Buffer.alloc(6, 0x80), 5)).toHaveLength(5)
  })
})
