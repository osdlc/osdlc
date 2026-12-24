/**
 * The README's calls, through the package name: one real read of this machine's process
 * table, and one over fake commands as a test of your own code would do it.
 */
import { expect, test } from 'vitest'

import {
  commandWords,
  lsofCwdArgv,
  psDetailsArgv,
  psFirstArgArgv,
  psProcessTableArgv,
  readProcessTable,
  readProcessTableAsync,
  type AsyncProcessTable,
  type AsyncProcessTableOptions,
  type ProcessArgv,
  type ProcessDetails,
  type ProcessRow,
  type ProcessTable,
  type ProcessTableOptions,
} from '@osdlc/process-table'

test('read the table, then more about the processes you care about', () => {
  const table: ProcessTable | null = readProcessTable()
  // Null on Windows, and when `ps` cannot be run.
  if (table === null) return

  const self: ProcessRow | undefined = table.rows.get(process.pid)
  expect(self?.ppid).toBe(process.ppid)
  expect(commandWords(self!.command).length).toBeGreaterThan(0)

  const details: ProcessDetails | undefined = table.details([process.pid]).get(process.pid)
  expect(details?.startedMs).toBeLessThanOrEqual(Date.now())

  const argv: ProcessArgv | undefined = table.argv([process.pid]).get(process.pid)
  expect(argv?.first).not.toBe('')

  expect(typeof table.cwds([process.pid]).get(process.pid)).toBe('string')
})

test('the same reads without blocking the event loop, with a signal to stop them', async () => {
  const options: AsyncProcessTableOptions = { signal: AbortSignal.timeout(10_000) }
  const table: AsyncProcessTable | null = await readProcessTableAsync(options)
  if (table === null) return

  const [details, cwds, argv] = await Promise.all([
    table.details([process.pid]),
    table.cwds([process.pid]),
    table.argv([process.pid]),
  ])
  expect(details.get(process.pid)?.startedMs).toBeLessThanOrEqual(Date.now())
  expect(typeof cwds.get(process.pid)).toBe('string')
  expect(argv.get(process.pid)?.first).not.toBe('')
})

test('a test replaces the commands, and can assert which ones ran', () => {
  const calls: string[][] = []
  type Runner = NonNullable<ProcessTableOptions['ps']>
  const ps: Runner = {
    run(argv) {
      calls.push(['ps', ...argv])
      const stdout = argv.includes('-A')
        ? '  501     1 node server.js\n  502   501 /Applications/My App/bin/tool --serve\n'
        : argv.includes('pid=,tty=,comm=')
          ? '  502 ttys004  /Applications/My App/bin/tool\n'
          : '  501 ttys003  Sun Dec  6 07:05:09 2026     node server.js PORT=8080 HOME=/Users/me\n'
      return { exitCode: 0, stdout, stderr: '' }
    },
  }
  const lsof: Runner = {
    run(argv) {
      calls.push(['lsof', ...argv])
      return { exitCode: 0, stdout: 'p501\nfcwd\nn/work/app\n', stderr: '' }
    },
  }
  const options: ProcessTableOptions = { platform: 'darwin', ps, lsof }
  const table = readProcessTable(options)!

  expect([...table.rows.keys()]).toEqual([501, 502])
  expect(table.details([501]).get(501)).toEqual({
    tty: '/dev/ttys003',
    startedMs: Date.UTC(2026, 11, 6, 7, 5, 9),
    env: { PORT: '8080', HOME: '/Users/me' },
  })
  // `ps` joins the arguments, so the table cannot say where this program's path ends.
  expect(table.argv([502]).get(502)).toEqual({
    first: '/Applications/My App/bin/tool',
    argv: null,
    words: ['/Applications/My App/bin/tool', '--serve'],
    tty: '/dev/ttys004',
  })
  expect(table.cwds([501]).get(501)).toBe('/work/app')

  expect(calls).toEqual([
    ['ps', ...psProcessTableArgv('darwin')],
    ['ps', ...psDetailsArgv([501])],
    ['ps', ...psFirstArgArgv([502])],
    ['lsof', ...lsofCwdArgv([501])],
  ])
})
