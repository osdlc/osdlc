/**
 * `readProcArgs` against this machine: its own process, and children started with known
 * arguments and environment. macOS under a Node.js that has `node:ffi`; elsewhere the tests
 * check that it says so.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterAll, beforeAll, describe, expect, test } from 'vitest'

import { procArgsSupport, readProcArgs } from '../src/index.ts'

const support = procArgsSupport()

test('the answer is the same on every call', () => {
  expect(procArgsSupport()).toBe(support)
})

describe.skipIf(support.supported)('where it cannot read', () => {
  test('it says why', () => {
    if (support.supported) return
    const expected = process.platform === 'darwin' ? 'no-ffi' : 'not-macos'
    expect(support.reason).toBe(expected)
    expect(support.message).not.toBe('')
  })

  test('readProcArgs returns null', () => {
    expect(readProcArgs(process.pid)).toBeNull()
  })
})

describe.skipIf(!support.supported)('this machine', () => {
  const SCRIPT = 'setInterval(() => {}, 1000)'
  // What a joined command line loses: spaces, an empty argument, a non-ASCII letter.
  const ARGS = ['two  spaces', '', 'héllo wörld', '--flag=a b']
  const ENV = { PROCARGS_NOTE: 'two words é', PROCARGS_EQUALS: 'x=y z=w', PROCARGS_EMPTY: '' }
  let dir: string
  const children: ChildProcess[] = []

  // The kernel hides the environment of a program that ships with macOS only while System
  // Integrity Protection is on, as it is on a Mac nobody has changed. Asked in `beforeAll`:
  // this block's body also runs where the tests are skipped, and `csrutil` is macOS only.
  let sipOn = true
  const hidden = <T>(env: T): T | null => (sipOn ? null : env)

  async function start(
    command: string,
    args: string[],
    options: { env?: Record<string, string>; argv0?: string; cwd?: string } = {},
  ): Promise<number> {
    const child = spawn(command, args, { stdio: 'ignore', env: {}, ...options })
    children.push(child)
    await new Promise<void>((resolve, reject) => {
      child.once('spawn', resolve)
      child.once('error', reject)
    })
    return child.pid!
  }

  beforeAll(() => {
    sipOn = /enabled/.test(execFileSync('csrutil', ['status'], { encoding: 'utf8' }))
    dir = realpathSync(mkdtempSync(join(tmpdir(), 'macos procargs é ')))
  })

  afterAll(() => {
    for (const child of children) child.kill('SIGKILL')
    rmSync(dir, { recursive: true, force: true })
  })

  test('this process', () => {
    const own = readProcArgs(process.pid)
    expect(own).not.toBeNull()
    // Not compared with `process.argv`, whose first two entries Node.js makes absolute.
    expect(own!.argv.length).toBeGreaterThan(0)
    expect(own!.executable).toMatch(/^\//)
    expect(own!.env).not.toBeNull()
  })

  test('a child: every argument whole, and its environment', async () => {
    const pid = await start(process.execPath, ['-e', SCRIPT, ...ARGS], { env: ENV })
    expect(readProcArgs(pid)).toEqual({
      executable: process.execPath,
      argv: [process.execPath, '-e', SCRIPT, ...ARGS],
      env: ENV,
    })
  })

  test('a child started with no environment has an empty one', async () => {
    const pid = await start(process.execPath, ['-e', SCRIPT])
    expect(readProcArgs(pid)?.env).toEqual({})
  })

  test('read at once after the start, whatever length the environment has', async () => {
    // A new process still has every string the kernel adds after the environment, with no
    // gap before them when the environment ends on a multiple of 8 bytes. Eight lengths in a
    // row cover that case, for an environment of one variable and of none.
    for (let length = 0; length < 8; length++) {
      const value = 'x'.repeat(length)
      const one = await start(process.execPath, ['-e', SCRIPT], { env: { PROCARGS_PAD: value } })
      expect(readProcArgs(one)?.env).toEqual({ PROCARGS_PAD: value })
      const none = await start(process.execPath, ['-e', SCRIPT, value])
      expect(readProcArgs(none)?.env).toEqual({})
    }
  })

  test('arguments at the kernel\u2019s size limit read as null, not as other data', async () => {
    // The data is then larger than the largest buffer the kernel takes, and it returns the
    // end of the data in place of the start.
    const argmax = Number(execFileSync('sysctl', ['-n', 'kern.argmax'], { encoding: 'utf8' }))
    const large = 'q'.repeat(argmax - 300 - 2 * process.execPath.length)
    const pid = await start(process.execPath, ['-e', SCRIPT, large])
    expect(readProcArgs(pid)).toBeNull()
  })

  test('an empty first argument stays first', async () => {
    const pid = await start(process.execPath, ['-e', SCRIPT, 'last'], {
      argv0: '',
      env: { PROCARGS_NOTE: 'x' },
    })
    expect(readProcArgs(pid)).toEqual({
      executable: process.execPath,
      argv: ['', '-e', SCRIPT, 'last'],
      env: { PROCARGS_NOTE: 'x' },
    })
  })

  test('a program that ships with macOS: arguments, and no environment', async () => {
    const pid = await start('/bin/sleep', ['30'], { env: ENV })
    expect(readProcArgs(pid)).toEqual({
      executable: '/bin/sleep',
      argv: ['/bin/sleep', '30'],
      env: hidden(ENV),
    })
  })

  test('a program that ships with macOS, with an empty first argument', async () => {
    // The kernel ends these bytes one string late, inside the environment it leaves out.
    const pid = await start('/bin/sleep', ['30'], { argv0: '', env: ENV })
    expect(readProcArgs(pid)).toEqual({
      executable: '/bin/sleep',
      argv: ['', '30'],
      env: hidden(ENV),
    })
  })

  test('a script whose first line gives the interpreter an option', async () => {
    const script = join(dir, 'with option')
    writeFileSync(script, `#!${process.execPath} --no-warnings\n${SCRIPT}\n`)
    chmodSync(script, 0o755)
    const pid = await start(script, ['an argument'])
    expect(readProcArgs(pid)?.argv).toEqual([
      process.execPath,
      '--no-warnings',
      script,
      'an argument',
    ])
  })

  test('a process that set its title: the title, and the environment it started with', async () => {
    const marker = join(dir, 'titled')
    const script = `process.title = 'my title'
      require('node:fs').writeFileSync(${JSON.stringify(marker)}, ''); ${SCRIPT}`
    const pid = await start(process.execPath, ['-e', script, 'last'], { env: ENV })
    await expect.poll(() => existsSync(marker), { timeout: 20_000 }).toBe(true)
    expect(readProcArgs(pid)).toEqual({
      executable: process.execPath,
      argv: ['my title', '', '', ''],
      env: ENV,
    })
  }, 30_000)

  test('a script: the interpreter is the first argument, the script path the next', async () => {
    const script = join(dir, 'my tool')
    writeFileSync(script, `#!${process.execPath}\n${SCRIPT}\n`)
    chmodSync(script, 0o755)
    const pid = await start(script, ['an argument'], { env: { PROCARGS_NOTE: 'x' } })
    const read = readProcArgs(pid)
    expect(read?.argv).toEqual([process.execPath, script, 'an argument'])
    expect(read?.executable).toBe(process.execPath)
    expect(read?.env).toEqual({ PROCARGS_NOTE: 'x' })
  })

  test('a program started by a relative path through a link keeps that path', async () => {
    symlinkSync('/bin/sleep', join(dir, 'tool'))
    const pid = await start('./tool', ['30'], { cwd: dir })
    expect(readProcArgs(pid)).toEqual({
      executable: './tool',
      argv: ['./tool', '30'],
      env: hidden({}),
    })
  })

  test('the environment is the one at start, whatever the process did since', async () => {
    const marker = join(dir, 'changed')
    const script = `process.env.ADDED = '1'; process.env.KEPT = 'changed'; delete process.env.GONE
      require('node:fs').writeFileSync(${JSON.stringify(marker)}, ''); ${SCRIPT}`
    const pid = await start(process.execPath, ['-e', script], { env: { KEPT: 'k', GONE: 'g' } })
    await expect.poll(() => existsSync(marker), { timeout: 20_000 }).toBe(true)
    expect(readProcArgs(pid)?.env).toEqual({ KEPT: 'k', GONE: 'g' })
  }, 30_000)

  test('null for an exited process its parent has not collected', async () => {
    // The shell starts a child that exits at once, then becomes a `sleep` that never
    // collects it.
    const parent = await start('/bin/sh', ['-c', '/usr/bin/true & exec /bin/sleep 30'])
    let exited: number | undefined
    await expect
      .poll(
        () => {
          const rows = execFileSync('ps', ['-ax', '-o', 'pid=,ppid=,stat='], { encoding: 'utf8' })
          const row = rows
            .split('\n')
            .map((line) => line.trim().split(/\s+/))
            .find(([, ppid, stat]) => ppid === String(parent) && stat?.startsWith('Z'))
          exited = row === undefined ? undefined : Number(row[0])
          return exited
        },
        { timeout: 20_000 },
      )
      .toBeDefined()
    expect(readProcArgs(exited!)).toBeNull()
  }, 30_000)

  test('null for a process that has exited, and for what is not a pid', async () => {
    const child = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' })
    await new Promise((resolve) => child.once('exit', resolve))
    expect(readProcArgs(child.pid!)).toBeNull()
    for (const pid of [0, -1, 1.5, Number.NaN, 2 ** 31]) expect(readProcArgs(pid)).toBeNull()
  })

  test.skipIf(process.getuid?.() === 0)('null for another user’s process', () => {
    // launchd runs as root.
    expect(readProcArgs(1)).toBeNull()
  })

  /** What a new Node.js started with `flags` answers. It reads the source, as these tests do. */
  function supportUnder(flags: string[]): unknown {
    const source = join(import.meta.dirname, '..', 'src', 'index.ts')
    // Whether it read, and not what: a failed assertion prints the value, and the
    // environment of the machine running the tests does not belong in a log.
    const script = `import { procArgsSupport, readProcArgs } from ${JSON.stringify(source)}
      console.log(JSON.stringify([procArgsSupport(), readProcArgs(process.pid) !== null]))`
    const out = execFileSync(process.execPath, [...flags, '--input-type=module', '-e', script], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return JSON.parse(out)
  }

  test('a Node.js started without node:ffi says no-ffi', () => {
    expect(supportUnder(['--no-experimental-ffi'])).toEqual([
      { supported: false, reason: 'no-ffi', message: expect.stringContaining('node:ffi') },
      false,
    ])
  })

  test('the permission model without --allow-ffi says ffi-refused, and with it reads', () => {
    expect(supportUnder(['--permission', '--allow-fs-read=*'])).toEqual([
      { supported: false, reason: 'ffi-refused', message: expect.stringContaining('--allow-ffi') },
      false,
    ])
    expect(supportUnder(['--permission', '--allow-fs-read=*', '--allow-ffi'])).toEqual([
      { supported: true },
      true,
    ])
  })

  test('a thousand reads leave the answer the same', async () => {
    const pid = await start(process.execPath, ['-e', SCRIPT, ...ARGS], { env: ENV })
    const first = readProcArgs(pid)
    for (let i = 0; i < 1000; i++) readProcArgs(process.pid)
    expect(readProcArgs(pid)).toEqual(first)
  })
})
