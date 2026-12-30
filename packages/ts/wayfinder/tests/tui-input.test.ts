/**
 * What the terminal UI does with keys that arrive in awkward ways: split
 * between two reads, several in one read, or while a refresh, a check or a
 * save is still running. And how its screens fit windows and text of
 * awkward sizes.
 */

import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

import { afterAll, afterEach, describe, expect, test, vi } from 'vitest'
import {
  CATALOG_SCHEMA_VERSION,
  type Catalog,
  type RunnerReport,
  type Task,
} from '@osdlc/system-model/detect'
import { displayWidth } from '@osdlc/ux'

import { configLocations } from '../src/config.ts'
import { SessionError, type RunPlan } from '../src/core/session.ts'
import { flushWrites } from '../src/core/writes.ts'
import type { SkillRow } from '../src/core/skills.ts'
import { createKeyReader, dropLast, ESCAPE_WAIT_MS } from '../src/tui/keys-input.ts'
import { runTui } from '../src/tui/index.ts'
import { entryChunks, fitEnd, line } from '../src/tui/style.ts'
import { cleanupAll, screen, testTui } from './tui-support.ts'

afterAll(cleanupAll)

const DOWN = '\x1b[B'
const UP = '\x1b[A'

function task(runner: string, name: string, over: Partial<Task> = {}): Task {
  return {
    id: `${runner}:${name}`,
    runner,
    path: [runner, name],
    argv: [runner, name],
    cwd: '.',
    display: `${runner} ${name}`,
    parameters: [],
    source: 'Makefile',
    origin: 'declared',
    tags: [],
    persistent: { value: false, declared: false },
    executes: 'local',
    ...over,
  }
}

function report(runner: string, tasks: Task[], over: Partial<RunnerReport> = {}): RunnerReport {
  return {
    runner,
    status: 'ok',
    chain: [{ label: 'target', hint: 'The target name.' }],
    tasks,
    skippedForExec: false,
    diagnostics: [],
    ...over,
  }
}

function catalog(reports: RunnerReport[]): Catalog {
  return {
    kind: 'catalog',
    schemaVersion: CATALOG_SCHEMA_VERSION,
    root: '/tmp/repo',
    generatedAt: new Date(0).toISOString(),
    discovery: 'walk',
    allowExec: false,
    reports,
  }
}

const snapshot = (reports: RunnerReport[]) => ({
  catalog: catalog(reports),
  cache: [],
  skills: [],
  origin: 'probe' as const,
})

/** A UI showing `reports`, as if a probe had answered. */
async function showing(reports: RunnerReport[], opts: Parameters<typeof testTui>[0] = {}) {
  const made = await testTui(opts)
  made.tui.state.catalog = catalog(reports)
  made.tui.state.probed = true
  made.tui.state.fromProbe = true
  made.tui.recompute()
  return made
}

const many = (n: number): Task[] => Array.from({ length: n }, (_, i) => task('make', `t${i}`))

const skill: SkillRow = {
  id: 'skill:.claude/skills/review/SKILL.md',
  name: 'review',
  description: null,
  argumentHint: null,
  path: '.claude/skills/review/SKILL.md',
  scope: 'project',
  origin: 'project',
  harnesses: ['claude'],
  invoke: '/review',
}

describe('the key reader joins split reads', () => {
  afterEach(() => void vi.useRealTimers())

  /** What reaches the UI for `reads`, then once the wait is over. */
  function read(...reads: string[]): { at: string[]; after: string[] } {
    vi.useFakeTimers()
    const got: string[] = []
    const reader = createKeyReader((chunk) => got.push(chunk))
    for (const r of reads) reader.push(r)
    const at = [...got]
    // And one more for the immediate after it.
    vi.advanceTimersByTime(ESCAPE_WAIT_MS + 1)
    return { at, after: got }
  }

  test.each([
    [['\x1b', '[A'], ['\x1b[A']],
    [['\x1b[', 'A'], ['\x1b[A']],
    [
      ['ab\x1b[1;', '2Ac'],
      ['ab', '\x1b[1;2Ac'],
    ],
    [['\x1bO', 'H'], ['\x1bOH']],
    [['\x1b[[', 'A'], ['\x1b[[A']],
    [['\x1b\x1b', '[A'], ['\x1b\x1b[A']],
    [['\x1b', 'f'], ['\x1bf']],
    [
      ['\x1b', '\x03'],
      ['\x1b', '\x03'],
    ],
    [
      ['\x1b', '\r'],
      ['\x1b', '\r'],
    ],
  ])('%j reads as %j', (reads, expected) => {
    expect(read(...reads)).toEqual({ at: expected, after: expected })
  })

  test('a lone escape is Esc once nothing follows it', () => {
    expect(read('\x1b')).toEqual({ at: [], after: ['\x1b'] })
    expect(read('\x1b\x1b')).toEqual({ at: [], after: ['\x1b\x1b'] })
  })

  test('a rest that was already waiting when the time ran out is still joined', async () => {
    // Only the timers: what a read after a stalled event loop finds comes
    // after the timer and before the next immediate.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const got: string[] = []
    const reader = createKeyReader((chunk) => got.push(chunk))
    reader.push('\x1b')
    vi.advanceTimersByTime(ESCAPE_WAIT_MS)
    reader.push('[B')
    await new Promise((r) => setImmediate(r))
    expect(got).toEqual(['\x1b[B'])
  })

  test('whole keys are passed on at once', () => {
    expect(read('x\x1b[A', '\x1b[5~').at).toEqual(['x\x1b[A', '\x1b[5~'])
  })

  test('nothing is passed on after stop', () => {
    vi.useFakeTimers()
    const got: string[] = []
    const reader = createKeyReader((chunk) => got.push(chunk))
    reader.push('\x1b')
    reader.stop()
    vi.advanceTimersByTime(ESCAPE_WAIT_MS * 2)
    expect(got).toEqual([])
  })
})

describe('over a real terminal', () => {
  test('an arrow key split between two reads does not quit; ^C gives the terminal back', async () => {
    const { tui } = await testTui()
    const raw: boolean[] = []
    const stdin = Object.assign(new PassThrough(), {
      isTTY: true,
      setRawMode: (on: boolean) => void raw.push(on),
    })
    const real = Object.getOwnPropertyDescriptor(process, 'stdin')!
    let out = ''
    const write = vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
      out += String(chunk)
      return true
    })
    const exit = vi.spyOn(process, 'exit').mockImplementation((() => {}) as never)
    Object.defineProperty(process, 'stdin', { configurable: true, value: stdin })
    try {
      void runTui(tui.session)
      await vi.waitFor(() => expect(out).toContain('p > build'), { timeout: 10_000 })
      stdin.write('\x1b')
      await new Promise((r) => setImmediate(r))
      stdin.write('[B')
      await new Promise((r) => setTimeout(r, ESCAPE_WAIT_MS * 2))
      expect(out).not.toContain('\x1b[?1049l')
      stdin.write('\x03')
      await vi.waitFor(() => expect(exit).toHaveBeenCalledWith(0))
      expect(out.endsWith('\x1b[?25h\x1b[?1049l')).toBe(true)
      expect(raw).toEqual([true, false])
    } finally {
      Object.defineProperty(process, 'stdin', real)
      write.mockRestore()
      exit.mockRestore()
    }
  })
})

describe('several keys in one read', () => {
  test('keys after the one that runs a task do nothing', async () => {
    const { tui, host } = await showing([report('make', [task('make', 'build')])])
    tui.feed('build\r\n')
    expect(host.handedOff).toHaveLength(1)
    expect(host.exits).toEqual([0])
  })

  test('keys after the one that quits do nothing', async () => {
    const { tui, host } = await showing([report('make', [task('make', 'build')])])
    tui.feed('\x03\r')
    expect(host.exits).toEqual([0])
    expect(host.handedOff).toEqual([])
  })

  test('a function key of a Linux console types nothing', async () => {
    const { tui } = await showing([report('make', [task('make', 'build')])])
    tui.feed('\x1b[[A')
    expect(tui.state.query).toBe('')
  })

  test('settings do not open over an argument line started meanwhile', async () => {
    const { tui } = await showing([
      report('just', [
        task('just', 'deploy', { parameters: [{ name: 'env', required: true, variadic: false }] }),
      ]),
    ])
    tui.feed(',\r')
    await tui.idle()
    expect(tui.state.entering).not.toBeNull()
    expect(tui.state.view).toBe('list')
  })
})

describe('typed text', () => {
  test('backspace removes a whole emoji, in the query, the arguments and a path', async () => {
    expect(dropLast('a😀')).toBe('a')
    // One character to a person: a family joined from three, and e with an accent after it.
    expect(dropLast('a👨\u200d👩\u200d👧')).toBe('a')
    expect(dropLast('cafe\u0301')).toBe('caf')
    expect(dropLast('')).toBe('')
    const withArgs = task('just', 'x', {
      parameters: [{ name: 'env', required: true, variadic: false }],
    })
    const { tui } = await showing([report('just', [withArgs])])
    tui.feed('x😀\x7f')
    expect(tui.state.query).toBe('x')
    tui.feed('\ra😀\x7f')
    expect(tui.state.entering?.text).toBe('a')
    tui.feed('\x1b')
    tui.feed(',')
    await tui.idle()
    tui.feed('ab😀\x7f')
    expect(tui.state.settings?.adding).toBe('b')
  })

  test('a line too long for the window shows its end and the cursor', async () => {
    const withArgs = task('just', 'deploy', {
      parameters: [{ name: 'env', required: true, variadic: false }],
    })
    const { tui } = await showing([report('just', [withArgs])])
    tui.feed(`\r${'x'.repeat(90)} --prod`)
    const args = screen(tui, 80).at(-2)!
    expect(args).toMatch(/^\$ just deploy …x+ --prod█$/)
    expect(displayWidth(args)).toBe(80)

    tui.feed('\x1b')
    tui.feed(`${'q'.repeat(90)}END`)
    expect(screen(tui, 80)[1]).toMatch(/^> …q+END█$/)

    tui.feed(',')
    await tui.idle()
    tui.feed(`a${'p'.repeat(90)}/end`)
    expect(screen(tui, 80).at(-1)).toMatch(/^add path: …p+\/end█$/)
  })

  test('a long command leaves half the line for what is typed', () => {
    const chunks = entryChunks(
      [{ text: 'c'.repeat(50) }],
      { text: `${'x'.repeat(30)}y` },
      { text: '█' },
      41,
    )
    expect(chunks.map((c) => c.text)).toEqual([`${'c'.repeat(19)}…`, `…${'x'.repeat(18)}y`, '█'])
    expect(line(chunks, 41)).toBe(`${chunks.map((c) => c.text).join('')}\x1b[K`)
  })

  test('fitEnd counts columns, not characters', () => {
    expect(fitEnd('構築テスト', 10)).toBe('構築テスト')
    expect(fitEnd('構築テスト', 6)).toBe('…スト')
  })
})

describe('a task that changed under the person', () => {
  const deploy = (argv: string[]): Task =>
    task('just', 'deploy', {
      argv,
      parameters: [{ name: 'env', required: true, variadic: false }],
    })

  test('Enter on the argument line does not run another command than it shows', async () => {
    const { tui, host } = await showing([report('just', [deploy(['just', 'deploy'])])])
    Object.assign(tui.session, {
      catalog: async () => snapshot([report('just', [deploy(['just', '--set', 'x', 'deploy'])])]),
    })
    tui.feed('\rdev')
    await tui.refresh()
    tui.feed('\r')
    expect(host.handedOff).toEqual([])
    expect(tui.state.message).toEqual({
      text: 'just deploy: changed while you typed; nothing ran',
      tone: 'error',
    })
  })

  test('or a task that is gone', async () => {
    const { tui, host } = await showing([report('just', [deploy(['just', 'deploy'])])])
    Object.assign(tui.session, { catalog: async () => snapshot([report('just', [])]) })
    tui.feed('\rdev')
    await tui.refresh()
    tui.feed('\r')
    expect(host.handedOff).toEqual([])
    expect(tui.state.message?.text).toBe('just deploy: no longer in the list; nothing ran')
  })

  test('or a task whose whole runner is gone', async () => {
    const { tui, host } = await showing([report('just', [deploy(['just', 'deploy'])])])
    Object.assign(tui.session, { catalog: async () => snapshot([report('make', [])]) })
    tui.feed('\rdev')
    await tui.refresh()
    tui.feed('\r')
    expect(host.handedOff).toEqual([])
    expect(tui.state.message?.text).toBe('just deploy: no longer in the list; nothing ran')
  })

  test('the reason a saved row did not run is still shown after the refresh', async () => {
    const { tui, host } = await showing([report('make', [task('make', 'build')])])
    tui.state.fromProbe = false
    const reason = 'make build: changed since the listing it came from'
    Object.assign(tui.session, {
      confirmRun: async () => {
        throw new SessionError('task-changed', reason)
      },
      catalog: async () => snapshot([report('make', [task('make', 'other')])]),
    })
    tui.feed('\r')
    await vi.waitFor(() => expect(tui.state.fromProbe).toBe(true))
    await tui.idle()
    expect(tui.state.loading).toBe(false)
    expect(tui.state.message).toEqual({ text: reason, tone: 'error' })
    expect(screen(tui)[2]).toContain(reason)
    expect(host.handedOff).toEqual([])
  })

  test('of two tasks with one id, the cursor reaches both and Enter runs its own', async () => {
    const same = (n: string): Task => task('make', 'same', { argv: ['make', n] })
    const { tui, host } = await showing([
      report('make', [task('make', 'a'), same('1'), same('2'), task('make', 'z')]),
    ])
    const at = [1, 2, 3].map(() => {
      tui.feed(DOWN)
      return tui.cursor()
    })
    expect(at).toEqual([1, 2, 3])
    tui.feed(UP)
    expect(tui.cursor()).toBe(2)
    tui.feed('\r')
    expect(host.handedOff[0]?.argv).toEqual(['make', '2'])
  })
})

describe('while a saved row is checked', () => {
  /** A UI whose check waits for `done`, and what the check was given. */
  async function checking() {
    const made = await showing([report('make', [task('make', 'build')])])
    made.tui.state.fromProbe = false
    let signal: AbortSignal | undefined
    let done = (): void => {}
    const confirmRun = vi.fn(
      (plan: RunPlan, _args: readonly string[], s: AbortSignal) =>
        new Promise<RunPlan>((resolve) => {
          signal = s
          done = () => resolve(plan)
        }),
    )
    Object.assign(made.tui.session, { confirmRun })
    made.tui.feed('\r')
    return { ...made, confirmRun, signal: () => signal!, done: () => done() }
  }

  test('quitting stops the check, and the task does not run', async () => {
    const { tui, host, signal, done } = await checking()
    tui.feed('\x1b')
    expect(signal().aborted).toBe(true)
    done()
    await new Promise((r) => setImmediate(r))
    expect(host.handedOff).toEqual([])
    expect(host.exits).toEqual([0])
  })

  test('a second Enter does not run it twice, even after the refresh ended', async () => {
    const { tui, host, done, confirmRun } = await checking()
    tui.state.fromProbe = true
    tui.feed('\r')
    expect(host.handedOff).toEqual([])
    done()
    await vi.waitFor(() => expect(host.handedOff).toHaveLength(1))
    expect(confirmRun).toHaveBeenCalledTimes(1)
    expect(host.exits).toEqual([0])
  })

  test('the check stays named, and Enter on another task says so and opens no argument line', async () => {
    const { tui, host, confirmRun } = await checking()
    const other = task('make', 'z', {
      parameters: [{ name: 'env', required: true, variadic: false }],
    })
    tui.state.catalog = catalog([report('make', [task('make', 'build'), other])])
    tui.recompute()
    tui.feed(DOWN)
    expect(tui.state.message?.text).toContain('checking make build')
    tui.feed('\r')
    expect(tui.state.message?.text).toBe('still checking make build; it runs once that ends')
    expect(tui.state.entering).toBeNull()
    expect(confirmRun).toHaveBeenCalledTimes(1)
    expect(host.handedOff).toEqual([])
  })

  test('a changed task is read again although a probe from before the change still runs', async () => {
    const { tui } = await showing([report('make', [task('make', 'build')])])
    tui.state.fromProbe = false
    const signals: AbortSignal[] = []
    const now = snapshot([report('make', [task('make', 'new')])])
    Object.assign(tui.session, {
      catalog: (opts: { signal: AbortSignal }) => {
        signals.push(opts.signal)
        return signals.length === 1 ? new Promise(() => {}) : Promise.resolve(now)
      },
      confirmRun: () => Promise.reject(new SessionError('task-changed', 'build changed', '')),
    })
    void tui.refresh()
    tui.feed('\r')
    await vi.waitFor(() => expect(signals).toHaveLength(2))
    expect(signals[0]!.aborted).toBe(true)
    await vi.waitFor(() => expect(tui.state.rows.map((r) => r.task.id)).toEqual(['make:new']))
    expect(tui.state.message?.text).toContain('build changed')
  })
})

describe('the list', () => {
  test('page down moves by the rows shown, with failed runners above them', async () => {
    const failed = ['a', 'b', 'c'].map((r) =>
      report(r, [], { status: 'error', diagnostics: [{ severity: 'error', message: 'boom' }] }),
    )
    const { tui } = await showing([report('make', many(50)), ...failed])
    const rows = screen(tui).filter((l) => l.includes('make > ')).length
    tui.feed('\x1b[6~')
    expect(tui.cursor()).toBe(rows)
  })

  test('the trust question is on screen after a long message', async () => {
    const { tui } = await showing([report('moon', [], { skippedForExec: true })])
    Object.assign(tui.session, { trustable: () => true })
    tui.state.message = { text: `saved to /home/${'x'.repeat(80)}`, tone: 'note' }
    tui.feed('\x13')
    expect(screen(tui, 80)[2]).toBe('trust this repository and its worktrees? y/n')
  })

  test('a shorter list or a taller window leaves no blank lines under hidden rows', async () => {
    const { tui } = await showing([report('make', many(50))])
    tui.feed('\x1b[F')
    screen(tui, 100, 20)
    const tall = screen(tui, 100, 64)
    expect(tall[3]).toBe('    make > t0')
    expect(tall[52]).toBe('>   make > t49')

    screen(tui, 100, 20)
    tui.state.catalog = catalog([report('make', [...many(5), task('make', 't49')])])
    tui.recompute()
    expect(screen(tui, 100, 20)[3]).toBe('    make > t0')
  })

  test('a tab that is gone after a refresh gives way to all', async () => {
    const just = report('just', [task('just', 'x')])
    const make = report('make', [task('make', 'build')])
    const { tui } = await showing([just, make])
    tui.feed('\t')
    expect(tui.state.runner).toBe('just')
    Object.assign(tui.session, { catalog: async () => snapshot([make]) })
    await tui.refresh()
    tui.recompute()
    expect(tui.state.runner).toBe('all')
    expect(screen(tui)[3]).toBe('>   make > build')
  })

  test('skills a filter hides are not called missing', async () => {
    const { tui } = await showing([])
    tui.state.skills = [skill]
    tui.feed('\x14')
    expect(screen(tui)[3]).toBe('    no skill passes the filters')
    tui.feed('\t')
    expect(screen(tui)[0]).toContain('[skills 1]')
    expect(screen(tui)[3]).toBe('    no skill passes the filters')
  })

  test('matched characters after an emoji are the ones marked', async () => {
    const { tui } = await showing([report('make', [task('make', '🚀deploy')])], {
      style: { level: 'none', theme: 'dark', attributes: true },
    })
    tui.feed("'deploy")
    const row = tui.frame(80, 24).split('\r\n')[3]!
    expect(row).toContain('🚀\x1b[22m\x1b[1m\x1b[4mdeploy\x1b[24m')
  })

  test('a frame never has more lines than the window', async () => {
    const failed = ['a', 'b', 'c'].map((r) =>
      report(r, [], { status: 'error', diagnostics: [{ severity: 'error', message: 'boom' }] }),
    )
    const { tui } = await showing([report('make', many(20)), ...failed])
    const lines = (height: number): string[] => screen(tui, 80, height)
    for (const height of [4, 5, 6, 8, 10, 12]) {
      expect(lines(height)).toHaveLength(height)
    }
    expect(lines(6).at(-1)).toContain('esc quit')
    tui.state.entering = { task: task('make', 't1'), text: 'arg' }
    expect(lines(7)).toHaveLength(7)
    expect(lines(7).at(-2)).toBe('$ make t1 arg█')
    tui.state.entering = null
    tui.feed('?')
    expect(lines(5)).toHaveLength(5)
    expect(lines(2)).toHaveLength(2)
  })

  test('wide characters in the command keep the line under the rule whole', async () => {
    const { tui } = await showing([report('make', [task('make', '構築テスト')])], {
      // No agent CLI, whatever this machine has.
      env: { PATH: '' },
    })
    // `make 構築テスト` is 15 columns and `target` 6: they do not fit in 24
    // with a gap of three.
    expect(screen(tui, 24).at(-3)).toBe('make 構築テスト')
    expect(screen(tui, 25).at(-3)).toBe('make 構築テスト   target')
    // `/構築テスト` is 11 columns and `skill for claude` 16.
    tui.state.catalog = catalog([])
    tui.state.skills = [{ ...skill, name: '構築テスト', invoke: '/構築テスト' }]
    tui.recompute()
    expect(screen(tui, 30).at(-3)).toBe('/構築テスト')
    expect(screen(tui, 31).at(-3)).toBe('/構築テスト   skill for claude')
  })
})

describe('settings edits', () => {
  const FILES = { 'package.json': JSON.stringify({ scripts: { build: 'echo b' } }) }
  const REPORTS = [
    report('just', [task('just', 'x')]),
    report('make', [task('make', 'x')]),
    report('npm', [task('npm', 'x')]),
  ]

  async function open(reports: RunnerReport[], opts: Parameters<typeof testTui>[0] = {}) {
    const made = await showing(reports, { files: FILES, ...opts })
    // The probe after an edit answers with the same runners.
    Object.assign(made.tui.session, { catalog: async () => snapshot(reports) })
    made.tui.feed(',')
    await made.tui.idle()
    const locations = configLocations(made.root, { PATH: process.env['PATH'] }, made.home)
    const saved = async (layer: 'user' | 'project') =>
      JSON.parse(await readFile(locations[layer], 'utf-8')) as {
        runners: { order?: string[]; disabled?: string[] }
      }
    return { ...made, saved }
  }

  test('two quick changes are both saved', async () => {
    const { tui, saved } = await open(REPORTS)
    tui.feed(` ${DOWN} `)
    await tui.idle()
    expect((await saved('project')).runners.disabled).toEqual(['just', 'make'])
  })

  test('edits made just before leaving are saved, and start no probe', async () => {
    const { tui, host, saved } = await open(REPORTS)
    const probe = vi.fn(async () => snapshot(REPORTS))
    Object.assign(tui.session, { catalog: probe })
    tui.feed(` ${DOWN} `)
    tui.quit(0)
    // What the real host waits for before it exits.
    await flushWrites()
    expect(host.exits).toEqual([0])
    expect((await saved('project')).runners.disabled).toEqual(['just', 'make'])
    expect(probe).not.toHaveBeenCalled()
  })

  test('settings opened again during a save wait for it', async () => {
    const { tui } = await open(REPORTS)
    const { session } = tui
    let release = (): void => {}
    const gate = new Promise<void>((done) => (release = done))
    const save = session.saveSetting.bind(session)
    const reload = vi.spyOn(session, 'reloadSettings')
    Object.assign(session, {
      saveSetting: async (...args: Parameters<typeof save>) => {
        await gate
        return save(...args)
      },
    })
    tui.feed(' ,,')
    await new Promise((r) => setImmediate(r))
    const early = reload.mock.calls.length
    release()
    await tui.idle()
    expect(tui.state.settings?.settings.settings).toContainEqual(
      expect.objectContaining({ key: 'runners.disabled', value: ['just'] }),
    )
    expect(early).toBe(0)
  })

  test('two quick moves both count', async () => {
    const { tui, saved } = await open(REPORTS)
    tui.feed(']]')
    await tui.idle()
    expect((await saved('user')).runners.order).toEqual(['make', 'npm', 'just'])
  })

  test('a move before every runner has answered saves nothing, and says why', async () => {
    const { tui } = await open(REPORTS)
    Object.assign(tui.state, { partial: REPORTS.slice(1), loading: true })
    tui.feed(']')
    await tui.idle()
    expect(tui.state.message?.text).toContain('still loading')
    expect(tui.session.runnerOrder()).toEqual([])
    // A first probe that failed is not loading.
    tui.state.loading = false
    tui.feed(']')
    await tui.idle()
    expect(tui.state.message?.text).toContain('saved runners.order')
  })

  test('a move keeps the runners this repository does not show', async () => {
    const { tui, saved } = await open(
      [report('npm', [task('npm', 'x')]), report('make', [task('make', 'x')])],
      { userConfig: { runners: { order: ['npm', 'cargo', 'moon', 'make', 'go'] } } },
    )
    tui.feed(']')
    await tui.idle()
    expect((await saved('user')).runners.order).toEqual(['cargo', 'moon', 'make', 'npm', 'go'])
    tui.feed('[')
    await tui.idle()
    expect((await saved('user')).runners.order).toEqual(['cargo', 'moon', 'npm', 'make', 'go'])
  })

  test('a move across a group, or of a runner that is off, saves nothing', async () => {
    const { tui, root } = await open([
      report('make', [task('make', 'x')]),
      report('package-manager', [task('package-manager', 'ci')]),
    ])
    tui.feed(']')
    await tui.idle()
    expect(tui.state.message).toBeNull()

    await writeFile(join(root, 'wayfinder.config.json'), '{"runners":{"disabled":["just"]}}')
    tui.feed('\x1b')
    tui.feed(',')
    await tui.idle()
    tui.feed(`${DOWN}${DOWN}`)
    expect(tui.state.settings?.at).toEqual({ kind: 'runner', runner: 'just' })
    tui.feed('[')
    await tui.idle()
    expect(tui.state.message).toBeNull()
  })

  test('a short window shows the last lines and, back at the top, the first', async () => {
    const { tui } = await open(REPORTS)
    for (let i = 0; i < 20; i++) tui.feed(DOWN)
    expect(screen(tui, 100, 16).join('\n')).toContain('user file: ')
    for (let i = 0; i < 20; i++) tui.feed(UP)
    expect(screen(tui, 100, 16)[3]).toMatch(/^RUNNERS/)
  })
})
