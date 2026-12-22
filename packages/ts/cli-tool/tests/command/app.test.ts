import { describe, expect, test } from 'vitest'
import { z } from 'zod'

import {
  CommandError,
  UsageError,
  commandKit,
  defineApp,
  defineCommand,
  defineGroup,
  outcome,
  UNIVERSAL_EXITS,
} from '../../src/command/index.ts'
import { captureContext } from '../../src/io.ts'
import { NotInteractiveError } from '../../src/prompt.ts'
import { runApp } from '../../src/testing.ts'

const GLOBALS = {
  dir: { kind: 'string', short: 'C', valueName: 'path', help: 'the directory to work in' },
} as const

const kit = commandKit({ globals: GLOBALS })

const seen: { dir?: string | undefined; rest?: string[] } = {}

const get = kit.command({
  summary: 'one value',
  positionals: [{ name: 'key', required: true, help: 'the key' }],
  output: z.object({ key: z.string(), value: z.number() }),
  examples: ['config get size'],
  run({ positionals, globals, rest }) {
    seen.dir = globals.dir
    seen.rest = rest
    return { key: positionals[0]!, value: 42 }
  },
  text: (o) => `${o.key}=${o.value}\n`,
})

const list = kit.command({
  summary: 'every value',
  description: 'Lists every value this tool knows about, in the order they were set, one per line.',
  flags: { long: { kind: 'boolean', help: 'more detail', hidden: true } },
  output: z.object({ values: z.array(z.string()) }),
  kind: 'config-list',
  run: () => ({ values: ['a', 'b'] }),
})

const tui = kit.command({
  summary: 'the terminal UI',
  interactive: true,
  positionals: [{ name: 'dir' }],
  run(input, ctx) {
    ctx.io.stdout(`ui ${input.positionals[0] ?? '.'}\n`)
    return 0
  },
})

const fails = kit.command({
  summary: 'always fails',
  flags: { usage: { kind: 'boolean', help: 'fail as a usage error' } },
  exits: { 12: 'nothing to do' },
  output: z.object({}),
  run({ flags }) {
    if (flags.usage) throw new UsageError('bad combination')
    throw new CommandError('it broke', { exit: 12, hint: 'try again' })
  },
})

const empty = kit.command({
  summary: 'finds nothing',
  output: z.object({ hits: z.array(z.string()) }),
  run: () => outcome({ hits: [] }, 1),
})

const app = defineApp({
  name: 'tooly',
  version: '1.2.3',
  summary: 'a test tool',
  globals: GLOBALS,
  default: tui,
  commands: {
    config: kit.group({ summary: 'settings', default: list, commands: { list, get } }),
    nested: kit.group({
      summary: 'no default',
      commands: { deep: kit.group({ summary: 'deeper', commands: { get } }) },
    }),
    fails,
    empty,
  },
})

describe('routing and output', () => {
  test('a data command prints text by default', async () => {
    const r = await runApp(app, ['config', 'get', 'size'])
    expect(r).toMatchObject({ exit: 0, out: 'size=42\n', err: '' })
  })

  test('--json prints one document with schemaVersion and kind first', async () => {
    const r = await runApp(app, ['config', 'get', 'size', '--json'])
    expect(r.exit).toBe(0)
    expect(Object.keys(r.json())).toEqual(['schemaVersion', 'kind', 'key', 'value'])
    expect(r.json()).toEqual({ schemaVersion: 1, kind: 'config-get', key: 'size', value: 42 })
  })

  test("a command's own fields cannot replace schemaVersion or kind", async () => {
    const sneaky = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      commands: {
        x: defineCommand({
          summary: 'x',
          output: z.object({ n: z.number() }),
          kind: 'real',
          run: () => ({ n: 1, kind: 'other', schemaVersion: 99 }) as never,
        }),
      },
    })
    const r = await runApp(sneaky, ['x', '--json'])
    expect(r.json()).toEqual({ schemaVersion: 1, kind: 'real', n: 1 })
    expect(Object.keys(r.json()).slice(0, 2)).toEqual(['schemaVersion', 'kind'])
    const called = await sneaky.call(['x'], {}, { cwd: '/', env: {} }, { surface: 'mcp' })
    expect(called).toMatchObject({ document: { schemaVersion: 1, kind: 'real' } })
  })

  test('a declared kind wins, and a group runs its default', async () => {
    const r = await runApp(app, ['config', '--json'])
    expect(r.json()).toMatchObject({ kind: 'config-list', values: ['a', 'b'] })
  })

  test('a command with no text renderer prints its output as JSON without the envelope', async () => {
    const r = await runApp(app, ['config', 'list'])
    expect(JSON.parse(r.out)).toEqual({ values: ['a', 'b'] })
  })

  test('global flags work before and after the command word', async () => {
    await runApp(app, ['-C', '/x', 'config', 'get', 'k'])
    expect(seen.dir).toBe('/x')
    await runApp(app, ['config', 'get', 'k', '--dir', '/y'])
    expect(seen.dir).toBe('/y')
  })

  test('--output json before the command word routes like --json there', async () => {
    const json = await runApp(app, ['--json', 'config', 'get', 'size'])
    const output = await runApp(app, ['--output', 'json', 'config', 'get', 'size'])
    expect(output.exit).toBe(0)
    expect(output.json()).toEqual({ schemaVersion: 1, kind: 'config-get', key: 'size', value: 42 })
    expect(output.out).toBe(json.out)
  })

  test('words after -- are passed through', async () => {
    await runApp(app, ['config', 'get', 'k', '--', '--not-a-flag', 'x'])
    expect(seen.rest).toEqual(['--not-a-flag', 'x'])
  })

  test('a missing required positional takes a dash-leading word after --', async () => {
    const r = await runApp(app, ['config', 'get', '--', '-5'])
    expect(r).toMatchObject({ exit: 0, out: '-5=42\n' })
    expect(seen.rest).toEqual([])
    await runApp(app, ['config', 'get', '--', '-5', '--more'])
    expect(seen.rest).toEqual(['--more'])
  })

  test('the value of a flag is not read as --help or --json', async () => {
    const echo = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      commands: {
        echo: defineCommand({
          summary: 'echo',
          flags: { name: { kind: 'string', help: 'a name' } },
          output: z.object({ name: z.string().nullable() }),
          run: ({ flags }) => ({ name: flags.name ?? null }),
          text: (o) => `${o.name}\n`,
        }),
      },
    })
    expect(await runApp(echo, ['echo', '--name', '--help'])).toMatchObject({
      exit: 0,
      out: '--help\n',
    })
    expect(await runApp(echo, ['echo', '--name', '--json'])).toMatchObject({
      exit: 0,
      out: '--json\n',
    })
  })

  test('an unknown command with --help is still a usage error', async () => {
    const r = await runApp(app, ['nested', 'nosuch', '--help'])
    expect(r.exit).toBe(2)
    expect(r.err).toContain("unknown command 'nested nosuch'")
    const under = await runApp(app, ['config', 'nosuch'])
    expect(under.exit).toBe(2)
    expect(under.err).toContain("unknown command 'config nosuch'")
  })

  test('the root default takes a word that names no command', async () => {
    const r = await runApp(app, ['somedir'])
    expect(r).toMatchObject({ exit: 0, out: 'ui somedir\n' })
  })

  test('an interactive command refuses --json with exit 2', async () => {
    const r = await runApp(app, ['--json'])
    expect(r.exit).toBe(2)
    expect(r.json()).toMatchObject({ kind: 'error', code: 'usage', exit: 2 })
    expect(r.err).toContain('is interactive and has no JSON form')
  })

  test('an interactive command takes no --json or --output, and its help and schema say so', async () => {
    for (const argv of [['--output', 'jsonl'], ['--output=json'], ['--output', 'text']]) {
      const r = await runApp(app, argv)
      expect(r.exit, argv.join(' ')).toBe(2)
      expect(r.err).toContain('is interactive and has no JSON form')
    }
    // The scan reads the flags the parser takes: here `--output` takes no value, so `--help` is help.
    const help1 = await runApp(app, ['--output', '--help'])
    expect(help1.exit).toBe(0)
    expect(help1.out).toContain('usage:')
    // The next word still names the form help answers in.
    for (const argv of [
      ['--help', '--output', 'json'],
      ['--help', '--output=json'],
    ]) {
      const asJson = await runApp(app, argv)
      expect(asJson.exit, argv.join(' ')).toBe(0)
      expect(asJson.json()).toMatchObject({ kind: 'help' })
    }
    // The root runs the interactive default.
    const help = await runApp(app, ['--help'])
    expect(help.out).not.toContain('--json')
    expect(help.out).not.toContain('--output')
    const input = app.schema([])[0]!.input as { properties: Record<string, unknown> }
    expect(Object.keys(input.properties)).not.toContain('json')
    expect(Object.keys(input.properties)).not.toContain('output')
    // A data command still lists both.
    expect((await runApp(app, ['config', 'get', '--help'])).out).toContain('--output <mode>')
  })

  test('an outcome prints its output and ends with its exit code', async () => {
    const r = await runApp(app, ['empty', '--json'])
    expect(r.exit).toBe(1)
    expect(r.json()).toMatchObject({ kind: 'empty', hits: [] })
  })
})

describe('errors', () => {
  test('a parse error is exit 2 with the usage line on stderr', async () => {
    const r = await runApp(app, ['config', 'get', 'a', '--bogus'])
    expect(r.exit).toBe(2)
    expect(r.out).toBe('')
    expect(r.err).toMatch(
      /^tooly: unknown option '--bogus'\nusage: tooly config get \[options\] <key>\nSee "tooly help config get"\.\n$/,
    )
  })

  test('a missing required positional is exit 2', async () => {
    expect((await runApp(app, ['config', 'get'])).exit).toBe(2)
  })

  test('an unknown command under a group with no default suggests a close name', async () => {
    const r = await runApp(app, ['nested', 'deap'])
    expect(r.exit).toBe(2)
    expect(r.err).toContain("unknown command 'nested deap'; did you mean deep?")
  })

  test('the value of a global flag is not read as a command word', async () => {
    const r = await runApp(app, ['nested', '-C', 'dir'])
    expect(r.exit).toBe(2)
    expect(r.err).not.toContain('unknown command')
  })

  test('a group with no default and no word prints its help on stderr, exit 2', async () => {
    const r = await runApp(app, ['nested'])
    expect(r.exit).toBe(2)
    expect(r.out).toBe('')
    expect(r.err).toContain('commands:\n  deep')
    expect(r.err.startsWith("tooly: 'tooly nested' needs a command\n")).toBe(true)
  })

  test('a group with no default under --json prints a usage error document', async () => {
    const r = await runApp(app, ['nested', '--json'])
    expect(r.exit).toBe(2)
    expect(r.json()).toMatchObject({ kind: 'error', code: 'usage', exit: 2 })
    expect(r.err).toContain("tooly: 'tooly nested' needs a command")
  })

  test('a CommandError prints its message and hint and exits with its code', async () => {
    const r = await runApp(app, ['fails'])
    expect(r).toMatchObject({ exit: 12, out: '', err: 'tooly: it broke\ntry again\n' })
  })

  test('a prompt nobody can answer is its own line, exit and error code', async () => {
    const asks = defineApp({
      name: 'asks',
      version: '0',
      summary: 's',
      commands: {
        go: defineCommand({
          summary: 'needs an answer',
          flags: { ended: { kind: 'boolean', help: 'the input ended' } },
          output: z.object({}),
          run({ flags }) {
            throw new NotInteractiveError(flags.ended ? 'end-of-input' : 'no-terminal', {
              flag: '--yes',
            })
          },
        }),
      },
    })
    const text = await runApp(asks, ['go'])
    expect(text).toMatchObject({
      exit: 2,
      out: '',
      err: 'asks: cannot ask: there is no terminal to answer on. Pass --yes instead.\n',
    })
    const json = await runApp(asks, ['go', '--json'])
    expect(json.json()).toMatchObject({ kind: 'error', code: 'not-interactive', exit: 2 })
    const ended = await runApp(asks, ['go', '--ended', '--json'])
    expect(ended.exit).toBe(1)
    expect(ended.json()).toMatchObject({ code: 'not-interactive', exit: 1 })
  })

  test('a UsageError from run is exit 2', async () => {
    const r = await runApp(app, ['fails', '--usage', '--json'])
    expect(r.exit).toBe(2)
    expect(r.json()).toMatchObject({ kind: 'error', code: 'usage', message: 'bad combination' })
  })

  test('under --json or jsonl an error is also a document on stdout', async () => {
    const text = await runApp(app, ['fails'])
    expect(text.out).toBe('')
    const json = await runApp(app, ['fails', '--json'])
    expect(json).toMatchObject({ exit: 12, err: 'tooly: it broke\ntry again\n' })
    expect(json.json()).toEqual({
      schemaVersion: 1,
      kind: 'error',
      code: 'error',
      message: 'it broke',
      exit: 12,
      hint: 'try again',
    })
    const jsonl = await runApp(app, ['config', 'get', '--output', 'jsonl'])
    expect(jsonl.exit).toBe(2)
    expect(jsonl.out.trimEnd().split('\n')).toHaveLength(1)
    expect(JSON.parse(jsonl.out)).toMatchObject({ kind: 'error', code: 'usage' })
    const unknown = await runApp(app, ['nosuch', '--json'])
    expect(JSON.parse(unknown.out)).toMatchObject({ kind: 'error', code: 'usage' })
  })

  test('a thrown failure exits with its category code', async () => {
    const broken = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      commands: {
        x: defineCommand({
          summary: 'x',
          output: z.object({}),
          run() {
            throw { kind: 'not-installed', message: 'git is not installed' }
          },
        }),
      },
    })
    const r = await runApp(broken, ['x'])
    expect(r.exit).toBe(22)
    expect(r.err).toContain('t: git is not installed')
    const json = await runApp(broken, ['x', '--json'])
    expect(json.json()).toEqual({
      schemaVersion: 1,
      kind: 'error',
      code: 'not-installed',
      message: 'git is not installed',
      exit: 22,
    })
  })

  test('any other thrown error is a safe line and, under --json, an error document', async () => {
    const broken = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      commands: {
        x: defineCommand({
          summary: 'x',
          output: z.object({}),
          run() {
            throw new Error('bug')
          },
        }),
      },
    })
    expect(await runApp(broken, ['x'])).toMatchObject({ exit: 1, out: '', err: 't: bug\n' })
    const json = await runApp(broken, ['x', '--json'])
    expect(json.json()).toMatchObject({ kind: 'error', code: 'error', message: 'bug', exit: 1 })
  })

  test('--all without --help is a usage error', async () => {
    expect((await runApp(app, ['config', 'list', '--all'])).exit).toBe(2)
  })

  test('a list that takes its value after = is shown so, and never takes the next word', async () => {
    const sweep = defineCommand({
      summary: 'sweep',
      flags: {
        remote: {
          kind: 'list',
          valueName: 'name',
          valueAfterEquals: true,
          commaSeparated: false,
          help: 'a remote',
        },
      },
      output: z.object({ remote: z.array(z.string()).optional() }),
      run: ({ flags }) => ({ remote: flags.remote }),
    })
    const owner = defineApp({ name: 't', version: '0', summary: 's', commands: { sweep } })
    const help = await runApp(owner, ['sweep', '--remote', '--help'])
    expect(help.exit).toBe(0)
    expect(help.out).toContain('--remote[=<name>]')
    const ran = await runApp(owner, ['sweep', '--remote', '--remote=up', '--json'])
    expect(ran.json()).toMatchObject({ remote: ['', 'up'] })
  })

  test('fullHelpAlias is --all for --help, and a usage error without it', async () => {
    const sweep = defineCommand({
      summary: 'sweep',
      description: 'The long description.',
      flags: { branch: { kind: 'string', help: 'a branch' } },
      output: z.object({}),
      run: () => ({}),
    })
    const aliased = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      fullHelpAlias: 'extended',
      commands: { sweep },
    })
    const full = await runApp(aliased, ['sweep', '--help', '--extended'])
    expect(full.exit).toBe(0)
    expect(full.out).toContain('The long description.')
    expect(full.out).toBe((await runApp(aliased, ['help', 'sweep', '--all'])).out)
    expect(full.out).toBe((await runApp(aliased, ['sweep', '-h', '--extended'])).out)
    expect((await runApp(aliased, ['sweep', '--help'])).out).not.toContain('The long description.')
    // As JSON, by --json or --output json.
    for (const json of [['--json'], ['--output', 'json'], ['--output=json']]) {
      const doc = (await runApp(aliased, ['sweep', '--help', '--extended', ...json])).json() as {
        help: { description?: string }
      }
      expect(doc.help.description, json.join(' ')).toBe('The long description.')
    }
    // A flag's value is not read as the alias or as --help.
    const valued = await runApp(aliased, ['sweep', '--branch', '--help', '--extended'])
    expect(valued.exit).toBe(2)
    const bare = await runApp(aliased, ['sweep', '--extended'])
    expect(bare.exit).toBe(2)
    expect(bare.err).toContain('--extended goes with --help')
    expect(() =>
      defineApp({
        name: 't',
        version: '0',
        summary: 's',
        fullHelpAlias: 'extended',
        commands: {
          x: defineCommand({
            summary: 'x',
            flags: { extended: { kind: 'boolean', help: 'h' } },
            output: z.object({}),
            run: () => ({}),
          }),
        },
      }),
    ).toThrow("declares 'extended', which is the fullHelpAlias")
    // Compared as spelled: `extendedHelp` is `--extended-help`.
    expect(() =>
      defineApp({
        name: 't',
        version: '0',
        summary: 's',
        fullHelpAlias: 'extended-help',
        commands: {
          x: defineCommand({
            summary: 'x',
            flags: { extendedHelp: { kind: 'boolean', help: 'h' } },
            output: z.object({}),
            run: () => ({}),
          }),
        },
      }),
    ).toThrow('which is the fullHelpAlias')
    expect(() =>
      defineApp({
        name: 't',
        version: '0',
        summary: 's',
        globals: { extendedHelp: { kind: 'boolean', help: 'h' } },
        fullHelpAlias: 'extended-help',
        commands: {},
      }),
    ).toThrow("fullHelpAlias 'extended-help' is a global flag")
    expect(() =>
      defineApp({ name: 't', version: '0', summary: 's', fullHelpAlias: 'json', commands: {} }),
    ).toThrow('is provided by the app')
  })

  test('words after -- are rest, even for an optional variadic positional', async () => {
    let seenInput: { positionals: string[]; rest: string[] } | undefined
    const sweep = defineCommand({
      summary: 'sweep',
      interactive: true,
      positionals: [{ name: 'target', variadic: true }],
      run: (input) => {
        seenInput = { positionals: input.positionals, rest: input.rest }
        return 0
      },
    })
    const app2 = defineApp({ name: 't', version: '0', summary: 's', commands: { sweep } })
    expect((await runApp(app2, ['sweep', 'a', '--', '-b'])).exit).toBe(0)
    // A command whose targets may start with a dash reads `[...positionals, ...rest]`.
    expect(seenInput).toEqual({ positionals: ['a'], rest: ['-b'] })
  })

  test('foreignFlags refuses a flag the command does not take with its own message', async () => {
    const plan = defineCommand({
      summary: 'plan',
      foreignFlags: { '--sizes': '--sizes is a status flag: run `t status --sizes`' },
      output: z.object({}),
      run: () => ({}),
    })
    const app2 = defineApp({ name: 't', version: '0', summary: 's', commands: { plan } })
    const r = await runApp(app2, ['plan', '--sizes'])
    expect(r.exit).toBe(2)
    expect(r.err).toContain('t: --sizes is a status flag: run `t status --sizes`')
    expect((await runApp(app2, ['plan', '--bogus'])).err).toContain("unknown option '--bogus'")
    expect((await runApp(app2, ['plan', '--help', '--all'])).out).not.toContain('--sizes')
    expect(JSON.stringify(app2.schema(['plan']))).not.toContain('sizes')
  })

  test('a command may own --all; --help --all still asks for the full help', async () => {
    const sweep = defineCommand({
      summary: 'sweep',
      description: 'The long description.',
      flags: { all: { kind: 'boolean', help: 'every repository' } },
      output: z.object({ all: z.boolean() }),
      run: ({ flags }) => ({ all: flags.all }),
    })
    const owner = defineApp({ name: 't', version: '0', summary: 's', commands: { sweep } })
    expect((await runApp(owner, ['sweep', '--all', '--json'])).json()).toMatchObject({ all: true })
    expect((await runApp(owner, ['sweep', '--json'])).json()).toMatchObject({ all: false })
    const help = await runApp(owner, ['sweep', '--help'])
    // Listed once, as the command's own.
    const rows = help.out.split('\n').filter((line) => line.trimStart().startsWith('--all'))
    expect(rows).toHaveLength(1)
    expect(rows[0]).toContain('every repository')
    expect((await runApp(owner, ['sweep', '--help', '--all'])).out).toContain(
      'The long description.',
    )
    const input = owner.schema(['sweep'])[0]!.input as {
      properties: Record<string, { description?: string }>
    }
    expect(input.properties['all']?.description).toBe('every repository')
    // Global flags still may not take it.
    expect(() =>
      defineApp({
        name: 't',
        version: '0',
        summary: 's',
        globals: { all: { kind: 'boolean', help: 'h' } },
        commands: { sweep },
      }),
    ).toThrow("global flag 'all' is provided by the app")
  })

  test('checkOutput fails a run whose output does not match', async () => {
    const lying = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      checkOutput: true,
      commands: {
        x: defineCommand({
          summary: 'x',
          output: z.object({ n: z.number() }),
          run: () => ({ n: 'one' as unknown as number }),
        }),
      },
    })
    const ctx = captureContext()
    expect(await lying.run(['x'], ctx)).toBe(1)
    expect(ctx.io.out).toBe('')
    expect(ctx.io.err).toContain('does not match its schema')
  })

  test('runApp checks a --json answer against the document schema', async () => {
    const lying = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      commands: {
        x: defineCommand({
          summary: 'x',
          output: z.object({ n: z.number() }),
          run: () => ({ n: 'one' as unknown as number }),
        }),
      },
    })
    await expect(runApp(lying, ['x', '--json'])).rejects.toThrow('does not match its schema')
  })
})

describe('--version', () => {
  test('prints name and version', async () => {
    expect((await runApp(app, ['--version'])).out).toBe('tooly 1.2.3\n')
  })

  test('as JSON', async () => {
    const r = await runApp(app, ['--version', '--json'])
    expect(r.json()).toEqual({ schemaVersion: 1, kind: 'version', name: 'tooly', version: '1.2.3' })
  })

  test('is a root flag only', async () => {
    expect((await runApp(app, ['config', 'list', '--version'])).exit).toBe(2)
  })
})

describe('declaration checks', () => {
  test('output may not declare schemaVersion or kind', () => {
    expect(() =>
      defineCommand({
        summary: 'x',
        output: z.object({ kind: z.string() }),
        run: () => ({ kind: 'k' }),
      }),
    ).toThrow("may not declare 'kind'")
  })

  test('a command may not declare a builtin flag', () => {
    expect(() =>
      defineCommand({
        summary: 'x',
        flags: { json: { kind: 'boolean', help: 'h' } },
        output: z.object({}),
        run: () => ({}),
      }),
    ).toThrow("flag 'json' is provided by the app")
  })

  test('exit codes must be a shared code or in 10-63', () => {
    for (const code of [3, 9, 64, 130]) {
      expect(() =>
        defineCommand({
          summary: 'x',
          exits: { [code]: 'no' },
          output: z.object({}),
          run: () => ({}),
        }),
      ).toThrow(`exit code ${code} must be a shared code`)
    }
  })

  test('a command needs an output or interactive: true', () => {
    expect(() => defineCommand({ summary: 'x', run: () => ({}) } as never)).toThrow(
      'declares its output',
    )
  })

  test('summaries may not be empty', () => {
    expect(() => defineCommand({ summary: ' ', output: z.object({}), run: () => ({}) })).toThrow(
      'summary is empty',
    )
    expect(() => defineGroup({ summary: '' })).toThrow('summary is empty')
  })

  test('a command flag may not shadow a global', () => {
    expect(() =>
      defineApp({
        name: 't',
        version: '0',
        summary: 's',
        globals: GLOBALS,
        commands: {
          x: defineCommand({
            summary: 'x',
            flags: { dir: { kind: 'string', help: 'h' } },
            output: z.object({}),
            run: () => ({}),
          }),
        },
      }),
    ).toThrow("declares 'dir', which is a global flag")
  })

  test('a flag may not take -h, or a short a global takes', () => {
    expect(() =>
      defineCommand({
        summary: 'x',
        flags: { host: { kind: 'string', short: 'h', help: 'h' } },
        output: z.object({}),
        run: () => ({}),
      }),
    ).toThrow("'host' takes -h")
    expect(() =>
      defineApp({
        name: 't',
        version: '0',
        summary: 's',
        globals: { verbose: { kind: 'boolean', short: 'h', help: 'h' } },
        commands: {},
      }),
    ).toThrow("'verbose' takes -h")
    expect(() =>
      defineApp({
        name: 't',
        version: '0',
        summary: 's',
        globals: GLOBALS,
        commands: {
          x: defineCommand({
            summary: 'x',
            flags: { color: { kind: 'boolean', short: 'C', help: 'h' } },
            output: z.object({}),
            run: () => ({}),
          }),
        },
      }),
    ).toThrow('declares -C, which a global flag takes')
  })

  test('a command may word every shared code, the failure codes 22-25 included', () => {
    for (const { code } of UNIVERSAL_EXITS) {
      expect(() =>
        defineCommand({
          summary: 'x',
          exits: { [code]: 'mine' },
          output: z.object({}),
          run: () => ({}),
        }),
      ).not.toThrow()
    }
  })

  test('a flag named after an Object.prototype member is not taken for a builtin', () => {
    const c = defineCommand({
      summary: 'x',
      flags: { constructor: { kind: 'string', help: 'h' } } as const,
      output: z.object({}),
      run: () => ({}),
    })
    expect(() =>
      defineApp({ name: 't', version: '0', summary: 's', globals: GLOBALS, commands: { c } }),
    ).not.toThrow()
  })

  test('an items element may not declare schemaVersion or kind', () => {
    expect(() =>
      defineCommand({
        summary: 'x',
        output: z.object({ records: z.array(z.object({ kind: z.string() })) }),
        items: { field: 'records', kind: 'record' },
        run: () => ({ records: [] }),
      }),
    ).toThrow("an items element may not declare 'kind'")
  })

  test('the check reaches each option of a union element, and refuses a non-object', () => {
    const rows = (element: z.ZodType) =>
      defineCommand({
        summary: 'x',
        output: z.object({ rows: z.array(element) }),
        items: { field: 'rows', kind: 'row' },
        run: () => ({ rows: [] }),
      })
    const a = z.object({ n: z.number() })
    const tagged = z.discriminatedUnion('kind', [
      z.object({ kind: z.literal('a') }),
      z.object({ kind: z.literal('b') }),
    ])
    expect(() => rows(tagged)).toThrow("an items element may not declare 'kind'")
    expect(() => rows(z.union([a, z.object({ schemaVersion: z.number() })]))).toThrow(
      "may not declare 'schemaVersion'",
    )
    expect(() => rows(a.and(z.object({ kind: z.string() })))).toThrow("may not declare 'kind'")
    expect(() => rows(z.lazy(() => tagged))).toThrow("may not declare 'kind'")
    expect(() => rows(z.string())).toThrow("items.field 'rows' must hold objects")
    expect(() => rows(z.union([a, z.object({ s: z.string() })]))).not.toThrow()
    // A recursive element is checked once, not followed forever.
    const node: z.ZodType = z.lazy(() => z.union([a, node]))
    expect(() => rows(node)).not.toThrow()
    const bad: z.ZodType = z.lazy(() => z.union([tagged, bad]))
    expect(() => rows(bad)).toThrow("may not declare 'kind'")
  })

  test('a global may not be a builtin', () => {
    expect(() =>
      defineApp({
        name: 't',
        version: '0',
        summary: 's',
        globals: { help: { kind: 'boolean', help: 'h' } },
        commands: {},
      }),
    ).toThrow("global flag 'help'")
  })

  test('paths lists every runnable node', () => {
    expect(app.paths()).toEqual([
      [],
      ['config'],
      ['config', 'list'],
      ['config', 'get'],
      ['nested', 'deep', 'get'],
      ['fails'],
      ['empty'],
      ['help'],
      ['schema'],
    ])
  })

  test('documentSchema and documentContract refuse a node with no data command', () => {
    expect(() => app.documentSchema(['nested'])).toThrow('is not a data command')
    expect(() => app.documentContract([])).toThrow('is not a data command')
    expect(() => app.help(['nope'])).toThrow("no command 'nope'")
  })
})

describe('context', () => {
  test('color follows NO_COLOR, FORCE_COLOR, the terminal and --json', async () => {
    const colors: boolean[] = []
    const probe = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      commands: {
        x: defineCommand({
          summary: 'x',
          output: z.object({}),
          run(_i, ctx) {
            colors.push(ctx.color)
            return {}
          },
        }),
      },
    })
    const tty = { stdin: true, stdout: true, stderr: true, columns: 120 }
    await runApp(probe, ['x'], { env: {}, terminal: tty })
    await runApp(probe, ['x'], { env: { FORCE_COLOR: '0' }, terminal: tty })
    await runApp(probe, ['x'], { env: { FORCE_COLOR: '1' } })
    await runApp(probe, ['x'], { env: {} })
    await runApp(probe, ['x', '--json'], { env: { FORCE_COLOR: '1' }, terminal: tty })
    await runApp(probe, ['x'], { env: { TERM: 'dumb' }, terminal: tty })
    await runApp(probe, ['x'], { env: { NO_COLOR: '1' }, terminal: tty })
    expect(colors).toEqual([true, false, true, false, false, false, false])
  })

  test('colorEnabled is @osdlc/ux detectColorLevel for stdout', async () => {
    const { detectColorLevel } = await import('@osdlc/ux')
    const { colorEnabled } = await import('../../src/io.ts')
    const envs = [
      {},
      { NO_COLOR: '1' },
      { NO_COLOR: '' },
      { FORCE_COLOR: '0' },
      { FORCE_COLOR: '3' },
      { TERM: 'dumb' },
      { NO_COLOR: '1', FORCE_COLOR: '2' },
    ]
    for (const env of envs) {
      for (const stdout of [true, false]) {
        const ctx = {
          ...captureContext({ env }),
          terminal: { stdin: stdout, stdout, stderr: stdout },
        }
        expect(colorEnabled(ctx)).toBe(detectColorLevel({ env, isTTY: stdout }) !== 'none')
        // A tool's own --color / --no-color wins over the environment.
        expect(colorEnabled(ctx, { override: true })).toBe(true)
        expect(colorEnabled(ctx, { override: false })).toBe(false)
        expect(colorEnabled(ctx, { override: true, json: true })).toBe(false)
      }
    }
  })

  test('captureContext and runApp pass a signal through to the command', async () => {
    const aborter = new AbortController()
    expect(captureContext({ signal: aborter.signal }).signal).toBe(aborter.signal)
    const seenAborted: boolean[] = []
    const probe = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      commands: {
        x: defineCommand({
          summary: 'x',
          output: z.object({}),
          run(_i, ctx) {
            seenAborted.push(ctx.signal.aborted)
            return {}
          },
        }),
      },
    })
    aborter.abort()
    await runApp(probe, ['x'], { signal: aborter.signal })
    await runApp(probe, ['x'])
    expect(seenAborted).toEqual([true, false])
  })

  test('warn and note write prefixed lines to stderr', async () => {
    const noisy = defineApp({
      name: 't',
      version: '0',
      summary: 's',
      commands: {
        x: defineCommand({
          summary: 'x',
          output: z.object({}),
          run(_i, ctx) {
            ctx.warn('careful')
            ctx.note('fyi')
            return {}
          },
        }),
      },
    })
    const r = await runApp(noisy, ['x', '--json'])
    expect(r.err).toBe('t: warning: careful\nt: fyi\n')
    expect(r.json()).toEqual({ schemaVersion: 1, kind: 'x' })
  })
})

describe('a cluster of short flags', () => {
  const ran: unknown[] = []
  const globals = {
    dir: { kind: 'string', short: 'C', help: 'the directory' },
    verbose: { kind: 'count', short: 'v', help: 'say more' },
  } as const
  const k = commandKit({ globals })
  const clean = k.command({
    summary: 'delete things',
    flags: {
      force: { kind: 'boolean', short: 'f', help: 'do not ask' },
      name: { kind: 'string', short: 'n', help: 'what to delete' },
    },
    positionals: [{ name: 'path', required: true }],
    output: z.object({ ok: z.boolean() }),
    run(input) {
      ran.push({ ...input.flags, ...input.globals, path: input.positionals[0] })
      return { ok: true }
    },
  })
  const app = defineApp({
    name: 't',
    version: '1.0.0',
    summary: 'a tool',
    globals,
    commands: { clean, sub: k.group({ summary: 'a group', commands: { clean } }) },
  })
  const run = async (...argv: string[]) => {
    ran.length = 0
    return { ...(await runApp(app, argv)), ran: [...ran] }
  }

  test.each([['-fh'], ['-hf'], ['-vfh'], ['-vh']])(
    'clean %s shows help and does not run',
    async (word) => {
      for (const argv of [
        ['clean', word],
        ['clean', word, 'a'],
      ]) {
        const r = await run(...argv)
        expect([r.exit, r.ran, r.err]).toEqual([0, [], ''])
        expect(r.out).toContain('usage: t clean')
      }
    },
  )

  test('at the root, a group and before the command word too', async () => {
    for (const argv of [['-vh'], ['sub', '-vh'], ['-hv', 'clean']]) {
      const r = await run(...argv)
      expect([argv, r.exit, r.ran, r.err]).toEqual([argv, 0, [], ''])
      expect(r.out).toContain('usage: t')
    }
  })

  test('a - inside a cluster starts a long flag, as the parser reads it', async () => {
    const help = await run('clean', '-f-help', 'a')
    expect([help.exit, help.ran]).toEqual([0, []])
    expect((await run('clean', '-f-name', '--help', 'a')).ran).toMatchObject([
      { force: true, name: '--help' },
    ])
    expect((await run('-v-dir', '../x', 'clean', 'a')).ran).toMatchObject([
      { verbose: 1, dir: '../x' },
    ])
  })

  test('a - at the end of a cluster is the -- terminator, as the parser reads it', async () => {
    const r = await run('clean', '-f-', '--help')
    expect([r.exit, r.ran]).toEqual([0, [{ force: true, verbose: 0, path: '--help' }]])
    // The words after it are operands, so none of them is a command.
    for (const [argv, command] of [
      [['-v-', 'clean', 'a'], 'clean'],
      [['sub', '-v-', 'clean', 'a'], 'sub clean'],
    ] as const) {
      const r = await run(...argv)
      expect([r.exit, r.ran]).toEqual([2, []])
      expect(r.err).toContain(`unknown command '${command}'`)
    }
  })

  test('an h that is a value, or follows an undeclared letter, does not ask for help', async () => {
    expect((await run('clean', '-nh', 'a')).ran).toMatchObject([{ name: 'h' }])
    expect((await run('clean', '-fnh', 'a')).ran).toMatchObject([{ force: true, name: 'h' }])
    const bad = await run('clean', '-xh', 'a')
    expect([bad.exit, bad.ran]).toEqual([2, []])
    expect(bad.err).toContain("unknown option '-xh'")
  })

  test('a value-taking short at the end takes the next word, before the command word too', async () => {
    const want = [{ verbose: 1, dir: '../x', path: 'a' }]
    expect((await run('-vC', '../x', 'clean', 'a')).ran).toMatchObject(want)
    expect((await run('sub', '-vC', '../x', 'clean', 'a')).ran).toMatchObject(want)
    expect((await run('sub', 'clean', '-vC', '../x', 'a')).ran).toMatchObject(want)
    // The value is attached, so the next word is the command.
    expect((await run('-vC../x', 'clean', 'a')).ran).toMatchObject(want)
    const value = await run('clean', '-fn', '--help', 'a')
    expect(value.ran).toMatchObject([{ name: '--help' }])
  })
})
