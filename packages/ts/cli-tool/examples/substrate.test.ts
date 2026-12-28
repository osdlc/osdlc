/**
 * The root entry used the way a consumer uses it: through the package name
 * only. Every export of `@osdlc/cli-tool` appears here at least once.
 * `tests/exports.test.ts` checks that.
 */

import { EventEmitter } from 'node:events'
import { closeSync, mkdtempSync, openSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import {
  askChecklist,
  askChoice,
  askText,
  askYesNo,
  canPrompt,
  captureContext,
  captureIo,
  closestMatches,
  colorEnabled,
  columns,
  DEFAULT_WIDTH,
  helpWidth,
  MAX_WIDTH,
  wrapText,
  reveal,
  revealLine,
  stripEach,
  defineCli,
  DOMAIN_EXIT_MAX,
  DOMAIN_EXIT_MIN,
  didYouMean,
  discardTypeAhead,
  envVars,
  homeDir,
  EXIT,
  EXIT_FAILURE,
  exitCodeFor,
  failureOf,
  failWith,
  FAILURE_EXIT,
  isDomainExit,
  isYes,
  NotInteractiveError,
  type NotInteractiveReason,
  type NumberFlag,
  openTty,
  processContext,
  processIo,
  quietOnBrokenPipe,
  readLine,
  renderError,
  renderFailure,
  requireInteractive,
  runMain,
  systemDirs,
  TieredDirs,
  TieredDirsError,
  type AskChecklistOptions,
  type AskChoiceOptions,
  type ChecklistItem,
  type AskTextOptions,
  type AskYesNoOptions,
  type BooleanFlag,
  type Cli,
  type CliContext,
  type CliDecl,
  type CliIo,
  type CountFlag,
  type DiscardTypeAheadOptions,
  type EnumFlag,
  type EnvVars,
  type ExitCode,
  type FlagDecl,
  type FlagSpec,
  type FlagValues,
  type ListFlag,
  type MainFn,
  type OpenTtyOptions,
  type PromptOptions,
  type PromptTerminal,
  type RequireInteractiveOptions,
  type ParseResult,
  type PositionalDecl,
  type RunMainOptions,
  type StringFlag,
  type Stty,
  type Terminal,
  type ResolveOptions,
  type TristateFlag,
  type InstallKind,
  type UpdateCheck,
  type VendorDirs,
  type StripControlsOptions,
  type StripEachTag,
} from '@osdlc/cli-tool'

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'cli-tool-example-'))
})
afterEach(() => rmSync(dir, { recursive: true, force: true }))

// The flags of a small tool, each kind once. Declared once, they drive both
// the parser and the help text.
const verbose: CountFlag = { kind: 'count', short: 'v', help: 'say more' }
const all: BooleanFlag = { kind: 'boolean', help: 'every repository' }
const output: EnumFlag<'text' | 'json'> = {
  kind: 'enum',
  choices: ['text', 'json'],
  default: 'text',
  help: 'report format',
}
const name: StringFlag = { kind: 'string', valueName: 'name', help: 'a name' }
const scope: ListFlag = { kind: 'list', valueName: 'list', default: [], help: 'what to sweep' }
const color: TristateFlag = { kind: 'tristate', help: 'force color', offHelp: 'no color' }
const jobs: NumberFlag = { kind: 'number', integer: true, min: 1, help: 'how many at once' }
const path: PositionalDecl = { name: 'path', variadic: true, help: 'a checkout' }

const flags = { verbose, all, output, name, scope, color, jobs } satisfies FlagSpec
const decl: CliDecl<typeof flags> = {
  name: 'tooly',
  summary: 'Say what can go away.',
  flags,
  positionals: [path],
}
const cli: Cli<typeof flags> = defineCli(decl)
const anyFlag: FlagDecl = verbose

test('flags are declared once and parsed to typed values', () => {
  const io: CliIo = captureIo()
  const result: ParseResult<typeof flags> = cli.parse(
    ['-vv', '--all', '--output=json', '--scope', 'a,b', '--jobs', '2', '/repo'],
    io,
  )
  expect(result.status).toBe('ok')
  if (result.status !== 'ok') return
  const values: FlagValues<typeof flags> = result.values
  expect(values).toMatchObject({
    verbose: 2,
    all: true,
    output: 'json',
    scope: ['a', 'b'],
    jobs: 2,
  })
  expect(values.color).toBeUndefined()
  expect(result.positionals).toEqual(['/repo'])
  expect(anyFlag.kind).toBe('count')
})

test('a usage error comes back as a value, with nothing written to a stream', () => {
  const io = captureIo()
  const result = cli.parse(['--output', 'xml'], io)
  expect(result.status).toBe('error')
  expect(io.out + io.err).toBe('')
  expect(cli.help()).toContain('--output <value>')
})

test('exit codes: the universal three and the tool-owned band', () => {
  const code: ExitCode = EXIT.usage
  expect(code).toBe(2)
  expect([EXIT.ok, EXIT.error]).toEqual([0, 1])
  expect(isDomainExit(DOMAIN_EXIT_MIN)).toBe(true)
  expect(isDomainExit(DOMAIN_EXIT_MAX)).toBe(true)
  expect(isDomainExit(EXIT.usage)).toBe(false)
})

test('a main function is driven against a captured context', async () => {
  const main: MainFn = (argv, ctx: CliContext) => {
    ctx.io.stdout(`hello ${argv.join(' ')} from ${ctx.cwd}\n`)
    return EXIT.ok
  }
  const ctx = captureContext({ cwd: '/work', env: { TOOLY: '1' } })
  expect(await main(['a', 'b'], ctx)).toBe(0)
  expect(ctx.io.out).toBe('hello a b from /work\n')
  expect(processContext().cwd).toBe(process.cwd())
})

test('runMain turns a thrown error into one line on stderr and exit 1', async () => {
  const context = captureContext()
  const options: RunMainOptions = { name: 'tooly', context, argv: [] }
  const before = process.exitCode
  try {
    await runMain(() => {
      throw new Error('boom')
    }, options)
    expect(context.io.err).toBe('tooly: boom\n')
    expect(process.exitCode).toBe(EXIT.error)
  } finally {
    // Bun 1.4.2 treats an undefined reset as unset and exits 1, so restore 0 instead.
    process.exitCode = before ?? 0
  }
})

test('runMain names a newer published version and prints a notice once a day', async () => {
  // A person at a terminal: stdout and stderr are both terminals.
  const terminal = { stdin: true, stdout: true, stderr: true }
  const install: InstallKind = 'npm'
  const update: UpdateCheck = {
    package: '@acme/tooly',
    install,
    // In a real tool only `package` is given: the latest comes from the npm
    // registry and the cache is in the tool's cache directory.
    fetchLatest: async () => '0.27.1',
    cacheDir: dir,
    now: () => Date.UTC(2026, 0, 1),
  }
  const before = process.exitCode
  try {
    const version = captureContext({ env: {}, terminal })
    await runMain(() => 0, {
      name: 'tooly',
      version: '0.20.5',
      update,
      context: version,
      argv: ['--version'],
    })
    expect(version.io.out).toBe('tooly 0.20.5 (0.27.1 available: npm i -g @acme/tooly)\n')

    const first = captureContext({ env: {}, terminal })
    await runMain(() => 0, { name: 'tooly', version: '0.20.5', update, context: first, argv: [] })
    expect(first.io.err).toContain('tooly: 0.27.1 is available; this is 0.20.5.')

    // Once a day only, and never under CI or with OSDLC_NO_UPDATE_CHECK=1.
    const again = captureContext({ env: {}, terminal })
    await runMain(() => 0, { name: 'tooly', version: '0.20.5', update, context: again, argv: [] })
    expect(again.io.err).toBe('')
  } finally {
    process.exitCode = before ?? 0
  }
})

test('quietOnBrokenPipe ends a run whose reader went away with exit 0', () => {
  // `runMain` installs it on the process streams; a tool with its own entry
  // point installs it itself.
  const stream = new EventEmitter()
  const exits: number[] = []
  quietOnBrokenPipe(stream as never, (code) => exits.push(code))
  stream.emit('error', Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }))
  expect(exits).toEqual([0])
})

// A `Failure` from `@osdlc/result`: a kind to branch on, a message, a hint.
const SIGNED_OUT = {
  kind: 'not-authenticated',
  message: 'gh is not signed in to GitHub.',
  hint: 'Run `gh auth login`.',
}

/** What `FailureError` from `@osdlc/result` is: an `Error` carrying the failure. */
function thrownFailure(): Error {
  return Object.assign(new Error(SIGNED_OUT.message), { failure: SIGNED_OUT })
}

test('runMain renders a thrown failure as one line and the failure category exit code', async () => {
  const context = captureContext()
  const before = process.exitCode
  try {
    await runMain(
      () => {
        throw thrownFailure()
      },
      { name: 'tooly', context, argv: [] },
    )
    expect(context.io.err).toBe('tooly: gh is not signed in to GitHub. Run `gh auth login`.\n')
    expect(process.exitCode).toBe(EXIT_FAILURE.service)
  } finally {
    process.exitCode = before ?? 0
  }
})

test('a main holding a Result failure reports it and returns its exit code with failWith', () => {
  const context = captureContext()
  expect(failWith(context, SIGNED_OUT, { name: 'tooly' })).toBe(23)
  expect(context.io.err).toBe(renderFailure(SIGNED_OUT, 'tooly'))
  expect(exitCodeFor({ kind: 'not-installed', message: 'gh is not installed.' })).toBe(
    FAILURE_EXIT['not-installed'],
  )
  expect(exitCodeFor({ kind: 'exit', message: 'it failed' })).toBe(EXIT.error)
  expect(failureOf(thrownFailure())).toBe(SIGNED_OUT)
  expect(failureOf(new Error('plain'))).toBeNull()
})

test('every error line goes through renderError, which strips terminal controls', () => {
  expect(renderError('no branch x', 'tooly')).toBe('tooly: no branch x\n')
  expect(renderError('title \u001b]0;pwned\u0007set', 'tooly')).toBe('tooly: title set\n')
})

test('processIo is the real streams; captureIo is the test double', () => {
  const real: CliIo = processIo
  expect(typeof real.stdout).toBe('function')
  const fake = captureIo()
  fake.stderr('x')
  expect(fake.err).toBe('x')
})

test('asking yes or no reads one line and falls back to the default', () => {
  const file = join(dir, 'in')
  writeFileSync(file, 'yes\n')
  const fd = openSync(file, 'r')
  const written: string[] = []
  const options: AskYesNoOptions = { defaultYes: false, write: (t) => written.push(t), fd }
  try {
    expect(askYesNo('Delete it?', options)).toBe(true)
  } finally {
    closeSync(fd)
  }
  expect(written).toEqual(['Delete it? [y/N] '])
  expect(isYes(' Y ')).toBe(true)
  expect(isYes('nope')).toBe(false)
  writeFileSync(file, 'first\nsecond\n')
  const again = openSync(file, 'r')
  try {
    expect(readLine(again)).toBe('first')
  } finally {
    closeSync(again)
  }
  expect(typeof canPrompt()).toBe('boolean')
})

test('keys typed before a question are thrown away, through stty on a terminal', () => {
  // A fake stty stands in for the terminal; the real one is the default.
  const modes: string[][] = []
  const stty: Stty = (args) => {
    modes.push([...args])
    return args[0] === '-g' ? 'saved' : ''
  }
  const file = join(dir, 'typed')
  writeFileSync(file, 'y\n')
  const fd = openSync(file, 'r')
  try {
    const options: DiscardTypeAheadOptions = { fd, stty }
    expect(discardTypeAhead(options)).toBe(2)
  } finally {
    closeSync(fd)
  }
  expect(modes.at(-1)).toEqual(['saved'])
})

test('asking for text or one of a list, with an answer required', () => {
  const file = join(dir, 'answers')
  writeFileSync(file, 'feature\n7\nupstream\n2\n\n')
  const fd = openSync(file, 'r')
  const written: string[] = []
  // `isTerminal` stands in for a real terminal; `required` then lets it answer.
  const common: PromptOptions = {
    fd,
    isTerminal: true,
    required: true,
    write: (t) => written.push(t),
  }
  try {
    const text: AskTextOptions = { ...common, default: 'main' }
    expect(askText('Branch?', text)).toBe('feature')
    const choice: AskChoiceOptions<'origin' | 'upstream'> = { ...common, default: 'origin' }
    // `7` is not on the list, so it asks again and reads the next line.
    expect(askChoice('Push to?', ['origin', 'upstream'], choice)).toBe('upstream')
    // A checklist: `2` ticks the second row, the empty line accepts.
    const rows: ChecklistItem[] = [
      { label: 'branch:feat/a', checked: true },
      { label: 'branch:feat/b' },
      { label: 'branch:main', disabled: 'the default branch' },
    ]
    const checklist: AskChecklistOptions = common
    expect(askChecklist('Delete which?', rows, checklist)).toEqual([0, 1])
  } finally {
    closeSync(fd)
  }
  expect(written.join('')).toContain('  2) upstream\n')

  // Piped input does not answer a required question: it throws, and runMain
  // turns that into exit 2 with the flag to pass instead.
  writeFileSync(file, 'y\n')
  const piped = openSync(file, 'r')
  try {
    expect(() => askYesNo('Delete it?', { fd: piped, required: true, flag: '--yes' })).toThrow(
      NotInteractiveError,
    )
  } finally {
    closeSync(piped)
  }
})

test('finding a terminal to ask on when stdin is a pipe', () => {
  // A regular file and a fake isTerminal stand in for /dev/tty.
  const device = join(dir, 'tty')
  writeFileSync(device, 'y\n')
  const options: OpenTtyOptions = { path: device, isTerminal: (fd) => fd > 2 }
  const tty: PromptTerminal | null = openTty(options)
  expect(tty?.source).toBe('device')
  try {
    expect(askYesNo('Go?', { fd: tty!.fd, write: () => {}, discardTypeAhead: false })).toBe(true)
  } finally {
    tty?.close()
  }

  const nowhere: RequireInteractiveOptions = {
    path: join(dir, 'none'),
    isTerminal: () => false,
    flag: '--yes',
  }
  let error: unknown
  try {
    requireInteractive(nowhere)
  } catch (e) {
    error = e
  }
  expect(error).toBeInstanceOf(NotInteractiveError)
  const reason: NotInteractiveReason = (error as NotInteractiveError).reason
  expect(reason).toBe('no-terminal')
  expect((error as NotInteractiveError).exit).toBe(EXIT.usage)
})

test('re-exported helpers: close matches and per-OS directories', () => {
  expect(closestMatches('lst', ['list', 'link', 'status'])).toContain('list')
  expect(didYouMean('lsit', ['list', 'status'])).toContain('list')

  const vars: EnvVars = envVars('TOOLY')
  const vendorDirs: VendorDirs = { vendor: 'com.example', envVars: vars }
  const options: ResolveOptions = { home: dir, env: {} }
  const dirs: TieredDirs = systemDirs(vendorDirs, options)
  expect(dirs.standalone('tooly').config().path).toContain('tooly')

  // With no home directory there is nowhere to put them.
  const noHome = (): TieredDirs => systemDirs(vendorDirs, { env: {} })
  expect(noHome).toThrow(TieredDirsError)
  expect(noHome).toThrow(expect.objectContaining({ code: 'MISSING_BASE_DIR' }))
  // The home they are built on, for a `~` that must mean the same one.
  expect(homeDir({ platform: 'linux', env: { HOME: '/home/ada' } })).toBe('/home/ada')
})

test('untrusted text shows its hidden characters', () => {
  // Nothing is removed: each hidden character shows as \u{XXXX}.
  expect(reveal('red \x1b[31mtext\x1b[0m\nnext line')).toBe(
    'red \\u{001B}[31mtext\\u{001B}[0m\nnext line',
  )
  expect(revealLine('file\u202etxt.exe\tsize\r\n')).toBe('file\\u{202E}txt.exe\\tsize\\r\\n')
})

test('a line of untrusted values keeps its own text', () => {
  // The path ends in an unfinished sequence. Cleaned on its own, it cannot take the reason.
  expect(stripEach`cannot remove ${'/tmp/a\x1b]'}: ${'permission denied'}`).toBe(
    'cannot remove /tmp/a: permission denied',
  )
  // With options, it is a tag that keeps line feeds or tabs.
  const options: StripControlsOptions = { newline: true }
  const lines: StripEachTag = stripEach(options)
  expect(lines`git said: ${'one\ntwo\x1b]'}.`).toBe('git said: one\ntwo.')
})

test('help text is wrapped when it is rendered', () => {
  const ctx: CliContext = { ...captureContext(), env: { NO_COLOR: '1' } }
  const terminal: Terminal = { stdin: true, stdout: true, stderr: true, columns: 60 }
  expect(colorEnabled({ ...ctx, terminal })).toBe(false)
  expect(helpWidth(terminal.columns)).toBe(60)
  expect(helpWidth(500)).toBe(MAX_WIDTH)
  expect(helpWidth()).toBe(DEFAULT_WIDTH)
  expect(wrapText('a long line of prose that goes past the width', 20)).toBe(
    'a long line of prose\nthat goes past the\nwidth',
  )
  expect(columns([{ term: '--json', text: 'one JSON document' }])).toBe(
    '  --json  one JSON document',
  )
})
