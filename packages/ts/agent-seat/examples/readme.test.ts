/**
 * The README's quick start, run through the package name with a recording
 * command runner standing in for tmux.
 */
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { CommandRunner } from '@osdlc/command-seam'
import { expect, test } from 'vitest'

import { hostRegistry, makeHerdrAppHost, makeTmuxHost, requirePart } from '@osdlc/agent-seat'

test('the quick start opens a claude session in tmux', () => {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run: (argv) => {
      calls.push(argv)
      return { exitCode: 0, stdout: '', stderr: '' }
    },
  }
  const hosts = {
    ...hostRegistry({ runtimeDir: mkdtempSync(join(tmpdir(), 'agent-seat-readme-')) }),
    tmux: makeTmuxHost({ runner, available: () => true }),
  }

  const tmux = hosts.tmux
  expect(tmux.available()).toBe(true)
  const open = requirePart(tmux, 'session')
  const { exitCode } = open({
    cwd: process.cwd(),
    harness: 'claude',
    binary: 'claude',
    prompt: 'Summarise the open TODOs in this repository.',
    title: 'todo review',
    sessionId: 'todo-review',
  })

  expect(exitCode).toBe(0)
  const created = calls.find((argv) => argv[0] === 'new-session')!
  expect(created).toContain('-c')
  expect(created.join(' ')).toContain('claude')
  expect(created.join(' ')).toContain('Summarise the open TODOs in this repository.')
})

test('list returns every session the host shows, with the id each was opened for', () => {
  // `tmux list-sessions`: name, pane dead, session id (base64url), the pane's process and
  // terminal, window name, the folder it was opened in.
  const listed = `sd-todo-review-1a2b3c4d\t0\t${Buffer.from('todo-review').toString('base64url')}\t4242\t/dev/ttys004\tclaude\t/work/repo\n`
  const runner: CommandRunner = { run: () => ({ exitCode: 0, stdout: listed, stderr: '' }) }
  const hosts = { tmux: makeTmuxHost({ runner }) }

  const { sessions, complete } = requirePart(hosts.tmux, 'list')()
  expect(complete).toBe(true)
  expect(sessions.map((s) => [s.handle, s.cwd, s.sessionId])).toEqual([
    ['sd-todo-review-1a2b3c4d', '/work/repo', 'todo-review'],
  ])
})

test('the Herdr desktop app host opens a session through hc', () => {
  const calls: string[][] = []
  const runner: CommandRunner = {
    run: (argv) => {
      calls.push(argv)
      return { exitCode: 0, stdout: '{"address":"t1","state":"live"}', stderr: '' }
    },
  }
  const hosts = {
    'herdr-app': makeHerdrAppHost({ runner, available: () => true, appAvailable: () => false }),
  }

  const app = hosts['herdr-app']
  expect(app.available()).toBe(true)
  const { exitCode } = requirePart(
    app,
    'session',
  )({
    cwd: process.cwd(),
    harness: 'claude',
    binary: 'claude',
    prompt: 'Summarise the open TODOs in this repository.',
    title: 'todo review',
    sessionId: 'todo-review',
  })
  expect(exitCode).toBe(0)
  expect(calls[0]?.slice(0, 2)).toEqual(['run', '--bg'])
  expect(calls[0]).toContain('agent-seat.session=todo-review')
})

test('a host without a part says so', () => {
  const hosts = hostRegistry({ runtimeDir: mkdtempSync(join(tmpdir(), 'agent-seat-readme-')) })
  expect(() => requirePart(hosts.terminal, 'send')).toThrow(/terminal/)
})
