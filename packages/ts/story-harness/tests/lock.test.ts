/**
 * One `story-shots` run at a time per machine. Each test runs the real command
 * and its built script with a stand-in `docker` on the PATH, whose container
 * runs until the test lets it finish. Needs the built `dist/`.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const BIN = join(import.meta.dirname, '..', 'bin', 'story-shots.js')

// `docker run` logs its start and end, and runs until `<run>.finish` exists or
// `docker kill` names it.
const DOCKER = `#!/usr/bin/env bash
case "$1" in
  image) echo linux/amd64 ;;
  # Slow, as the engine is: the command must wait for the container, not for this.
  # It fails before the container has started, and hangs under STUCK.
  kill)
    echo "$2" >> "$STUB/kills"
    [[ -z "$STUCK" ]] || exec sleep 5
    sleep 0.5; [[ -e "$STUB/$2.started" ]] || exit 1; touch "$STUB/$2.killed" ;;
  run)
    while [[ "$1" != --name ]]; do shift; done
    touch "$STUB/$RUN.launched"
    sleep "\${START_DELAY:-0}"
    touch "$STUB/$2.started"
    echo "start $RUN" >> "$STUB/log"
    until [[ -e "$STUB/$RUN.finish" ]]; do
      if [[ -e "$STUB/$2.killed" ]]; then echo "killed $RUN" >> "$STUB/log"; exit 137; fi
      sleep 0.05
    done
    echo "end $RUN" >> "$STUB/log" ;;
esac
`

let work: string
let started: ChildProcess[]

beforeEach(() => {
  work = realpathSync(mkdtempSync(join(tmpdir(), 'lock-')))
  started = []
  mkdirSync(join(work, 'bin'))
  writeFileSync(join(work, 'bin', 'docker'), DOCKER, { mode: 0o755 })
  writeFileSync(join(work, 'log'), '')
})

afterEach(async () => {
  // Lets a container that outlived its killed command end too.
  for (const name of ['a', 'b']) finish(name)
  await Promise.all(started.map((child) => child.exitCode ?? child.signalCode ?? exited(child)))
  await vi.waitFor(() => {
    const lines = log()
    const count = (word: string) => lines.filter((l) => l.startsWith(word)).length
    expect(count('end') + count('killed')).toBe(count('start'))
  })
  rmSync(work, { recursive: true, force: true })
})

const finish = (name: string) => writeFileSync(join(work, `${name}.finish`), '')
const log = () => readFileSync(join(work, 'log'), 'utf8').split('\n').filter(Boolean)
const exited = (child: ChildProcess) =>
  new Promise<number | NodeJS.Signals | null>((resolve) =>
    child.on('close', (code, signal) => resolve(code ?? signal)),
  )

/** Starts the command on a package named `name`. Its default lock is under `work`. */
function start(name: string, env: Record<string, string> = {}, args: string[] = []) {
  const dir = join(work, name)
  mkdirSync(join(dir, 'storybook-static'), { recursive: true })
  writeFileSync(join(dir, 'storybook-static', 'index.json'), '{"v":5,"entries":{}}')
  const { STORY_SHOTS_LOCK: _, ...inherited } = process.env
  const child = spawn(process.execPath, [BIN, dir, ...args], {
    stdio: ['ignore', 'ignore', 'pipe'],
    env: {
      ...inherited,
      PATH: join(work, 'bin') + delimiter + process.env.PATH,
      TMPDIR: work,
      STUB: work,
      RUN: name,
      ...env,
    },
  })
  started.push(child)
  const run = { dir, child, stderr: '', exit: exited(child) }
  child.stderr.on('data', (chunk) => (run.stderr += chunk))
  return run
}

const running = (name: string) =>
  vi.waitFor(() => expect(log()).toContain(`start ${name}`), { timeout: 10_000 })
const says = (run: { stderr: string }, text: string) =>
  vi.waitFor(() => expect(run.stderr).toContain(text), { timeout: 10_000 })

describe('two story-shots runs', { timeout: 30_000 }, () => {
  it('run one after the other, and the second says once what it waits for', async () => {
    const a = start('a')
    await running('a')
    const b = start('b')
    const waiting = `story-shots: waiting for ${a.dir} (pid ${a.child.pid}) to finish`
    await says(b, waiting)
    // Past the first retry, so a line per retry would show.
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(log()).toEqual(['start a'])
    finish('a')
    finish('b')
    expect(await a.exit).toBe(0)
    expect(await b.exit).toBe(0)
    expect(log()).toEqual(['start a', 'end a', 'start b', 'end b'])
    expect(b.stderr.split(waiting)).toHaveLength(2)
    expect(existsSync(join(work, 'story-shots.lock'))).toBe(false)
  })

  it('do not wait for a holder that was killed', async () => {
    const a = start('a')
    await running('a')
    // 'exit', not 'close': its script lives on, and holds stderr open.
    const killed = new Promise((resolve) => a.child.on('exit', resolve))
    a.child.kill('SIGKILL')
    await killed
    expect(existsSync(join(work, 'story-shots.lock'))).toBe(true)
    const b = start('b')
    await running('b')
    finish('b')
    expect(await b.exit).toBe(0)
    expect(b.stderr).not.toContain('waiting for')
  })

  it('overlap under STORY_SHOTS_LOCK=off, which writes no lock', async () => {
    const env = { STORY_SHOTS_LOCK: 'off' }
    start('a', env)
    start('b', env)
    await running('a')
    await running('b')
    expect(log().filter((l) => l.startsWith('end'))).toEqual([])
    expect(existsSync(join(work, 'story-shots.lock'))).toBe(false)
  })

  it('lock the file STORY_SHOTS_LOCK names', async () => {
    const env = { STORY_SHOTS_LOCK: join(work, 'other.lock') }
    start('a', env)
    await running('a')
    expect(existsSync(env.STORY_SHOTS_LOCK)).toBe(true)
    expect(existsSync(join(work, 'story-shots.lock'))).toBe(false)
    await says(start('b', env), 'waiting for')
  })
})

describe('a story-shots run', { timeout: 30_000 }, () => {
  it.each([
    ['SIGINT', {}],
    ['SIGTERM', {}],
    ['SIGINT', { STORY_SHOTS_LOCK: 'off' }],
  ] as const)('stops its container on %s, then dies of it, with %j', async (signal, env) => {
    const a = start('a', env)
    await running('a')
    a.child.kill(signal)
    // Not an exit code: a shell loop around the command goes on after one.
    expect(await a.exit).toBe(signal)
    expect(log()).toEqual(['start a', 'killed a'])
    expect(existsSync(join(work, 'story-shots.lock'))).toBe(false)
  })

  it('stops a container that had not started yet when the signal came', async () => {
    const a = start('a', { START_DELAY: '2' })
    await vi.waitFor(() => expect(existsSync(join(work, 'a.launched'))).toBe(true), 10_000)
    a.child.kill('SIGINT')
    expect(await a.exit).toBe('SIGINT')
    expect(log()).toEqual(['start a', 'killed a'])
  })

  it('gives up on a stuck engine at a second signal, but not at a repeat of the first', async () => {
    const a = start('a', { STUCK: '1' })
    await running('a')
    a.child.kill('SIGINT')
    await says(a, 'stopping the container')
    a.child.kill('SIGINT')
    await new Promise((resolve) => setTimeout(resolve, 2500))
    expect(a.child.signalCode).toBeNull()
    // Past two retries, still the one `docker kill` that hangs.
    expect(readFileSync(join(work, 'kills'), 'utf8').trim().split('\n')).toHaveLength(1)
    a.child.kill('SIGINT')
    // It resolves on 'close', so nothing is left holding stderr open.
    expect(await a.exit).toBe('SIGINT')
    expect(a.stderr).toMatch(/may still be running; stop it with `docker kill story-shots-/)
    // The stand-in's container ended with its `docker run`.
    appendFileSync(join(work, 'log'), 'killed a\n')
    expect(existsSync(join(work, 'story-shots.lock'))).toBe(false)
  })

  it('stops waiting on SIGINT, and leaves the lock to its holder', async () => {
    const a = start('a')
    await running('a')
    const b = start('b')
    await says(b, 'waiting for')
    b.child.kill('SIGINT')
    expect(await b.exit).toBe('SIGINT')
    finish('a')
    expect(await a.exit).toBe(0)
    expect(log()).toEqual(['start a', 'end a'])
  })

  it('refuses a bad argument at once, while another run holds the lock', async () => {
    start('a')
    await running('a')
    const b = start('b', {}, ['--nope'])
    expect(await b.exit).toBe(2)
    expect(b.stderr).toContain('unknown argument --nope')
    expect(b.stderr).not.toContain('waiting for')
  })

  it('says how to go on when it cannot take the lock', async () => {
    mkdirSync(join(work, 'story-shots.lock'))
    const a = start('a')
    expect(await a.exit).toBe(1)
    expect(a.stderr).toContain(`could not take the lock ${join(work, 'story-shots.lock')}`)
    expect(a.stderr).toContain('STORY_SHOTS_LOCK')
  })
})
