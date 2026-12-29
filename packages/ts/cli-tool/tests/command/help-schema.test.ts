import { describe, expect, test } from 'vitest'
import { z } from 'zod'

import { UNIVERSAL_EXITS, commandKit, defineApp, defineCommand } from '../../src/command/index.ts'
import { captureContext } from '../../src/io.ts'
import { checkApp, runApp } from '../../src/testing.ts'
import { inputSchema } from '../../src/command/schema.ts'

const kit = commandKit({
  globals: {
    dir: { kind: 'string', short: 'C', valueName: 'path', help: 'the directory' },
  } as const,
})

const get = kit.command({
  summary: 'one value',
  description: 'Prints one value, read from the files this tool knows about.',
  flags: {
    secret: { kind: 'boolean', help: 'include secret values', hidden: true },
    format: { kind: 'enum', choices: ['a', 'b'] as const, default: 'a', help: 'the format' },
  },
  positionals: [{ name: 'key', required: true, help: 'the key' }],
  output: z.object({ key: z.string(), value: z.string().optional() }),
  examples: ['config get size'],
  exits: { 12: 'nothing to read' },
  run: ({ positionals }) => ({ key: positionals[0]! }),
})

const ui = kit.command({ summary: 'the UI', interactive: true, run: () => 0 })

const exec = kit.command({
  summary: 'run a thing',
  positionals: [{ name: 'id', required: true }],
  rest: { name: 'args' },
  output: z.object({ rest: z.array(z.string()) }),
  run: ({ rest }) => ({ rest }),
})

const app = defineApp({
  name: 'tooly',
  version: '1.0.0',
  summary: 'a test tool',
  description: 'A tool for tests.',
  globals: kit.globals,
  commands: {
    config: kit.group({
      summary: 'settings',
      commands: {
        get,
        deep: kit.group({ summary: 'deeper', commands: { leaf: get } }),
        secret: kit.group({ summary: 'hidden group', hidden: true, commands: { get } }),
      },
    }),
    ui,
  },
})

const execApp = defineApp({
  name: 'tooly',
  version: '1.0.0',
  summary: 'a test tool',
  globals: kit.globals,
  commands: { exec, config: kit.group({ summary: 'settings', commands: { get } }) },
})

describe('help', () => {
  test('help alone lists the top-level commands, one line each', async () => {
    const r = await runApp(app, ['help'])
    expect(r.exit).toBe(0)
    expect(r.out).toContain('commands:\n  config  settings (2 commands)\n  ui ')
    expect(r.out).not.toContain('deep')
    expect(r.out).toContain('More: "tooly help --all"')
  })

  test('--depth expands nested commands', async () => {
    const r = await runApp(app, ['help', '--depth', '2'])
    expect(r.out).toContain('  config  settings\n    get ')
    expect(r.out).toContain('    deep  deeper (1 command)')
    const all = await runApp(app, ['help', '--depth', 'all'])
    expect(all.out).toContain('      leaf')
  })

  test('a declared rest shows in the usage line after the positionals', async () => {
    const r = await runApp(execApp, ['help', 'exec'])
    expect(r.out).toContain('usage: tooly exec [options] <id> [-- <args>...]')
    const get = await runApp(execApp, ['help', 'config', 'get'])
    expect(get.out).not.toContain('[--')
  })

  test('help <command> shows that node; --help on a command is the same', async () => {
    const a = await runApp(app, ['help', 'config', 'get'])
    const b = await runApp(app, ['config', 'get', '--help'])
    expect(a.out).toBe(b.out)
    expect(a.out).toContain('usage: tooly config get [options] <key>')
    expect(a.out).toContain('--format <value>  the format (one of a, b; default "a")')
    expect(a.out).not.toContain('--secret')
    expect(a.out).not.toContain('Prints one value')
  })

  test('--full and --all add the description, hidden flags, exit codes and examples', async () => {
    const full = await runApp(app, ['help', 'config', 'get', '--full'])
    const all = await runApp(app, ['config', 'get', '--help', '--all'])
    expect(full.out).toBe(all.out)
    for (const text of [
      'Prints one value',
      '--secret',
      'exit codes:',
      '  12  nothing to read',
      'tooly config get size',
    ]) {
      expect(full.out).toContain(text)
    }
  })

  test('with no entry for a shared code, every shared line is as it was', () => {
    const exits = app.help(['config', 'get'], { full: true }).exits!
    expect(exits).toEqual([...UNIVERSAL_EXITS, { code: 12, meaning: 'nothing to read' }])
  })

  test("a command's entry for a shared code replaces the shared line, once", async () => {
    const find = kit.command({
      summary: 'find a key',
      output: z.object({}),
      exits: {
        1: 'no key matched, or any other failure',
        23: 'a service refused the caller or gave an unusable answer, for example the store refused the token',
      },
      run: () => ({}),
    })
    const tool = defineApp({
      name: 'tooly',
      version: '1.0.0',
      summary: 'a test tool',
      globals: kit.globals,
      commands: { find },
    })
    const text = tool.helpText(['find'], { full: true, width: 200 })
    expect(text.match(/^ +1 +/gm)).toHaveLength(1)
    expect(text.match(/^ +23 +/gm)).toHaveLength(1)
    expect(text).toMatch(/^ +1 +no key matched, or any other failure$/m)
    expect(text).toMatch(/^ +23 +a service refused .*, for example the store refused the token$/m)
    expect(text).not.toContain('a well-formed command failed')
    expect((await runApp(tool, ['help', 'find', '--full'])).out).toContain('no key matched')

    const doc = (await runApp(tool, ['help', 'find', '--full', '--json'])).json<{
      help: { exits: { code: number; meaning: string }[] }
    }>()
    expect(doc.help.exits.filter((e) => e.code === 1)).toEqual([
      { code: 1, meaning: 'no key matched, or any other failure' },
    ])
    expect(doc.help.exits.map((e) => e.code)).toEqual(UNIVERSAL_EXITS.map((e) => e.code))
  })

  test("shared codes come first in order, then the command's own codes in order", () => {
    const sweep = kit.command({
      summary: 'sweep',
      output: z.object({}),
      exits: {
        12: 'b',
        2: 'the command cannot run as typed, for example --all with a name',
        10: 'a',
      },
      run: () => ({}),
    })
    const tool = defineApp({
      name: 'tooly',
      version: '1.0.0',
      summary: 'a test tool',
      globals: kit.globals,
      commands: { sweep },
    })
    const exits = tool.help(['sweep'], { full: true }).exits!
    expect(exits.map((e) => e.code)).toEqual([0, 1, 2, 22, 23, 24, 25, 10, 12])
    expect(exits[2]).toEqual({
      code: 2,
      meaning: 'the command cannot run as typed, for example --all with a name',
    })
  })

  test('hidden groups appear only in the full help', async () => {
    expect((await runApp(app, ['help', 'config'])).out).not.toContain('hidden group')
    expect((await runApp(app, ['help', 'config', '--all'])).out).toContain('hidden group')
  })

  test('the JSON form says the same as the text', async () => {
    const r = await runApp(app, ['help', 'config', '--json'])
    const doc = r.json<{ kind: string; help: { commands: { name: string; more?: number }[] } }>()
    expect(doc.kind).toBe('help')
    expect(doc.help.commands.map((c) => c.name)).toEqual(['get', 'deep'])
    expect(doc.help.commands[1]!.more).toBe(1)
    expect((await runApp(app, ['config', '--help', '--json'])).out).toBe(r.out)
  })

  test('the root lists --version and the global flags', async () => {
    const help = app.help([], { depth: 0 })
    expect(help.flags!.map((f) => f.spelling)).toEqual([
      '-C, --dir <path>',
      '--version',
      '--json',
      '--output <mode>',
      '-h, --help',
      '--all',
    ])
    expect(app.help(['config'], { depth: 0 }).flags!.map((f) => f.name)).not.toContain('version')
  })

  test('a bad --depth or an unknown command is exit 2', async () => {
    expect((await runApp(app, ['help', '--depth', 'x'])).exit).toBe(2)
    const r = await runApp(app, ['help', 'nope'])
    expect(r.exit).toBe(2)
    expect(r.err).toContain("no command 'nope'")
  })

  test('help text wraps to the terminal width', async () => {
    const narrow = await runApp(app, ['help', 'config', 'get', '--all'], {
      terminal: { stdin: true, stdout: true, stderr: true, columns: 40 },
    })
    for (const line of narrow.out.split('\n')) expect(line.length).toBeLessThanOrEqual(40)
    expect(app.helpText(['config', 'get'], { full: true, width: 100 })).toContain(
      '--all             with --help: every flag, the long description and the exit codes',
    )
  })
})

describe('schema', () => {
  test('lists every node under the path with input and output schemas', async () => {
    const r = await runApp(app, ['schema', 'config', '--json'])
    const doc = r.json<{
      kind: string
      commands: { command: string; kind?: string; output?: unknown; group: boolean }[]
    }>()
    expect(doc.kind).toBe('schema')
    expect(doc.commands.map((c) => c.command)).toEqual([
      'tooly config',
      'tooly config get',
      'tooly config deep',
      'tooly config deep leaf',
      'tooly config secret',
      'tooly config secret get',
    ])
    expect(doc.commands[0]).toMatchObject({ group: true })
    expect(doc.commands[0]!.output).toBeUndefined()
    expect(doc.commands[1]!.kind).toBe('config-get')
  })

  test('the output schema fixes schemaVersion and kind', () => {
    const schema = app.documentSchema(['config', 'get']) as {
      properties: Record<string, { const?: unknown }>
      required: string[]
    }
    expect(schema.properties['schemaVersion']!.const).toBe(1)
    expect(schema.properties['kind']!.const).toBe('config-get')
    expect(schema.required).toEqual(['schemaVersion', 'kind', 'key'])
  })

  test('an interactive command has an input schema and no output schema', () => {
    const entry = app.schema(['ui'])[0]!
    expect(entry.interactive).toBe(true)
    expect(entry.input).toBeDefined()
    expect(entry.output).toBeUndefined()
  })

  test('the whole tree, including help and schema, has schemas', async () => {
    const r = await runApp(app, ['schema'])
    expect(r.exit).toBe(0)
    expect(JSON.parse(r.out).commands.length).toBe(10)
    expect(checkApp(app)).toEqual([])
  })

  test('inputSchema covers every flag kind and positional', () => {
    const schema = inputSchema(
      {
        b: { kind: 'boolean', help: 'b' },
        n: { kind: 'boolean', negatable: true, help: 'n' },
        t: { kind: 'tristate', help: 't' },
        c: { kind: 'count', short: 'v', help: 'c' },
        s: { kind: 'string', required: true, help: 's' },
        sd: { kind: 'string', default: 'x', help: 'sd' },
        e: { kind: 'enum', choices: ['p', 'q'], help: 'e' },
        port: {
          kind: 'number',
          integer: true,
          min: 1,
          max: 9,
          required: true,
          help: 'p',
        },
        share: { kind: 'number', default: 2, help: 'share' },
        l: { kind: 'list', default: ['z'], help: 'l' },
        binDir: { kind: 'list', help: 'l' },
      },
      [{ name: 'files', variadic: true, required: true }],
    ) as { properties: Record<string, Record<string, unknown>>; required: string[] }
    expect(schema.properties['n']).toMatchObject({
      type: 'boolean',
      default: true,
      'x-cli': { flag: '--no-n' },
    })
    expect(schema.properties['t']).toMatchObject({ 'x-cli': { flag: '--t', off: '--no-t' } })
    expect(schema.properties['c']).toMatchObject({ type: 'integer', 'x-cli': { short: '-v' } })
    expect(schema.properties['sd']).toMatchObject({ default: 'x' })
    expect(schema.properties['e']).toMatchObject({ enum: ['p', 'q'] })
    expect(schema.properties['port']).toMatchObject({
      type: 'integer',
      minimum: 1,
      maximum: 9,
    })
    expect(schema.properties['share']).toMatchObject({ type: 'number', default: 2 })
    expect(schema.properties['l']).toMatchObject({ type: 'array', default: ['z'] })
    expect(schema.properties['binDir']).toMatchObject({ 'x-cli': { flag: '--bin-dir' } })
    expect(schema.properties['files']).toMatchObject({
      type: 'array',
      'x-cli': { positional: 0, variadic: true },
    })
    expect(schema.required).toEqual(['s', 'port', 'files'])
  })
})

describe('a number flag in the command tree', () => {
  const port = { kind: 'number', integer: true, min: 1, default: 80, help: 'the port' } as const
  const serve = defineCommand({
    summary: 'serve',
    flags: { port },
    positionals: [{ name: 'dir', help: 'the folder' }],
    output: z.object({ port: z.number(), dir: z.string().optional() }),
    run: ({ flags, positionals }) => ({ port: flags.port, dir: positionals[0] }),
  })
  const served = defineApp({
    name: 'tooly',
    version: '1.0.0',
    summary: 'a test tool',
    commands: { serve },
  })

  test('takes the next word as its value, and refuses a wrong one', async () => {
    const r = await runApp(served, ['serve', '--port', '90', 'site', '--json'])
    expect(JSON.parse(r.out)).toMatchObject({ port: 90, dir: 'site' })
    const bad = await runApp(served, ['serve', '--port', '0'])
    expect(bad.exit).toBe(2)
    expect(bad.err).toContain('It takes a whole number, 1 or more.')
  })

  test('help says its spelling, limits and default', async () => {
    const r = await runApp(served, ['help', 'serve', '--json'])
    expect(r.out).toContain('--port <number>')
    expect(r.out).toContain('the port (a whole number, 1 or more)')
    expect((await runApp(served, ['help', 'serve'])).out).toContain('default 80')
  })

  test('a mistake in the declaration is refused where the command is declared', () => {
    const flags = { port: { ...port, default: 0 } }
    expect(() =>
      defineCommand({ summary: 's', flags, output: z.object({}), run: () => ({}) }),
    ).toThrow("'port' has the default 0")
  })
})

describe('an output that is strict, loose or has a catchall', () => {
  const command = (output: z.ZodObject) =>
    defineCommand({
      summary: 'one',
      output,
      run: () => ({ ok: true, extra: 1 }) as never,
    })
  const app = defineApp({
    name: 't',
    version: '1.0.0',
    summary: 'a tool',
    checkOutput: true,
    commands: {
      strict: command(z.strictObject({ ok: z.boolean() })),
      loose: command(z.looseObject({ ok: z.boolean() })),
      typed: command(z.object({ ok: z.boolean() }).catchall(z.string())),
      plain: command(z.object({ ok: z.boolean() })),
    },
  })

  test('the document schema keeps it', () => {
    const extra = (word: string) => app.documentSchema([word])['additionalProperties']
    expect(extra('strict')).toBe(false)
    expect(extra('loose')).toEqual({})
    expect(extra('typed')).toEqual({ type: 'string' })
    expect(extra('plain')).toBeUndefined()
  })

  test('checkOutput refuses a field a strict or typed output does not allow', async () => {
    for (const word of ['strict', 'typed']) {
      const ctx = captureContext({ cwd: '/', env: {} })
      expect([word, await app.run([word], ctx)]).toEqual([word, 1])
      expect(ctx.io.err).toContain('output does not match its schema')
    }
    for (const word of ['loose', 'plain']) {
      expect(await app.run([word], captureContext({ cwd: '/', env: {} }))).toBe(0)
    }
  })
})
