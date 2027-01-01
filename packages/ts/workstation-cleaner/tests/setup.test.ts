/** `workstation-cleaner setup`: its questions as JSON, the answers it saves, and what it refuses to save. */

import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { captureContext, NotInteractiveError } from '@osdlc/cli-tool'
import { afterEach, describe, expect, test } from 'vitest'
import { z } from 'zod'

import { main, type MainDeps } from '../src/cli.ts'
import { terminalPrompts, type Prompts } from '../src/setup.ts'
import type { Candidate, Plugin } from '../src/types.ts'

const cleanups: Array<() => void> = []
afterEach(() => {
  while (cleanups.length > 0) cleanups.pop()!()
})

/** A throwaway home with `~/dev`, a config when `config` is given, and the command run in it. */
function machine(config?: unknown) {
  const home = realpathSync(mkdtempSync(join(tmpdir(), 'workstation-cleaner-setup-')))
  cleanups.push(() => rmSync(home, { recursive: true, force: true }))
  mkdirSync(join(home, 'dev'))
  const file = join(home, '.config', 'workstation-cleaner', 'config.json')
  const write = (path: string, value: unknown): void => {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, typeof value === 'string' ? value : JSON.stringify(value))
  }
  if (config !== undefined) write(file, config)
  const env: Record<string, string> = { HOME: home, PATH: process.env.PATH ?? '' }
  return {
    home,
    file,
    env,
    write,
    /** The config file's JSON, or null when there is none. */
    saved: (): unknown => (existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : null),
    async run(argv: string[], { prompts, readStdin, uid, plugins }: MainDeps = {}, cwd = home) {
      const ctx = captureContext({ cwd, env })
      const code = await main(argv, ctx, {
        ...(prompts && { prompts }),
        ...(readStdin && { readStdin }),
        ...(uid !== undefined && { uid }),
        ...(plugins && { plugins }),
      })
      return { code, out: ctx.io.out, err: ctx.io.err }
    },
    /** `setup --answers -` with `answers` on stdin. */
    answer(answers: unknown, ...flags: string[]) {
      const text = typeof answers === 'string' ? answers : JSON.stringify(answers)
      return this.run(['setup', '--answers', '-', ...flags], { readStdin: () => text })
    },
  }
}

describe('setup --format json', () => {
  test('prints each question, with what a valid answer is, and writes nothing', async () => {
    const m = machine()
    const r = await m.run(['setup', '--format', 'json'])
    expect([r.code, r.err]).toEqual([0, ''])
    expect(JSON.parse(r.out)).toEqual({
      version: 1,
      file: m.file,
      fileExists: false,
      questions: [
        {
          key: 'targets',
          ask: 'Which folders hold your code?',
          why: 'Plugins such as git, cargo and node look in these.',
          answered: false,
          value: [],
          default: [],
          schema: { type: 'array', items: { type: 'string', minLength: 1 } },
        },
      ],
      warnings: [],
    })
    expect(existsSync(dirname(m.file))).toBe(false)
  })

  test('a question whose key is in the config is answered, its default too', async () => {
    const question = async (config: unknown) =>
      JSON.parse((await machine(config).run(['setup', '--format', 'json'])).out).questions[0]
    expect(await question({ targets: ['~/dev'] })).toMatchObject({
      answered: true,
      value: ['~/dev'],
    })
    expect(await question({ targets: [] })).toMatchObject({ answered: true, value: [] })
    expect(await question({ idleHours: 3 })).toMatchObject({ answered: false })
  })

  test('what is wrong with the config but does not stop it is in warnings', async () => {
    const r = await machine({ plugins: { ghost: {} } }).run(['setup', '--format', 'json'])
    expect(r.code).toBe(0)
    expect(JSON.parse(r.out).warnings).toEqual([
      expect.stringContaining('config names no plugin ghost'),
    ])
  })
})

describe('setup --answers', () => {
  test('saves the answer and keeps the rest of the config', async () => {
    const m = machine({ plugins: { cargo: { idleHours: 48 }, ghost: { a: 1 } } })
    const r = await m.answer({ targets: ['~/dev'] })
    expect(r).toMatchObject({ code: 0, out: `Saved targets = ["~/dev"] to ${m.file}\n` })
    expect(m.saved()).toEqual({
      plugins: { cargo: { idleHours: 48 }, ghost: { a: 1 } },
      targets: ['~/dev'],
    })
  })

  test('saves several folders in the order given, one named twice once', async () => {
    const m = machine()
    for (const name of ['src', 'work']) mkdirSync(join(m.home, name))
    symlinkSync(join(m.home, 'dev'), join(m.home, 'link-to-dev'))
    const again = [join(m.home, 'dev'), '~/dev/', '~/link-to-dev']
    const r = await m.answer({ targets: ['~/work', '~/dev', '~/src', ...again] })
    expect(r.code).toBe(0)
    expect(m.saved()).toEqual({ targets: ['~/work', '~/dev', '~/src'] })
  })

  test('reads a file, and with --format json says what was saved and what was so already', async () => {
    const m = machine()
    const answers = join(m.home, 'answers.json')
    m.write(answers, { targets: ['~/dev'] })
    const go = async () =>
      JSON.parse((await m.run(['setup', '--answers', answers, '--format', 'json'])).out)
    expect(await go()).toEqual({ version: 1, file: m.file, saved: ['targets'], unchanged: [] })
    expect(await go()).toEqual({ version: 1, file: m.file, saved: [], unchanged: ['targets'] })
    expect((await m.answer({ targets: ['~/dev'] })).out).toContain('Nothing to save')
  })

  test('the default declines the question, and no key leaves it unanswered', async () => {
    const m = machine()
    expect(await m.answer({})).toMatchObject({
      code: 0,
      out: 'No answers given, so nothing was saved\n',
    })
    expect(m.saved()).toBeNull()
    expect((await m.answer({ targets: [] })).code).toBe(0)
    expect(m.saved()).toEqual({ targets: [] })
  })

  test('--config names the file, made when there is none; the default one is left alone', async () => {
    const m = machine()
    const other = join(m.home, 'other', 'c.json')
    expect((await m.answer({ targets: ['~/dev'] }, '--config', other)).code).toBe(0)
    expect(JSON.parse(readFileSync(other, 'utf8'))).toEqual({ targets: ['~/dev'] })
    expect(m.saved()).toBeNull()
  })

  test.each([
    ['a relative folder', { targets: ['dev'] }, 'dev cannot be a target: it is not a full path'],
    ['a folder that is not there', { targets: ['~/gone'] }, 'there is no such folder'],
    ['a file', { targets: ['~/file'] }, 'there is no such folder'],
    [
      'a path the system cannot look up',
      { targets: [`~/${'x'.repeat(5000)}`] },
      'it cannot be read',
    ],
    ['the home folder', { targets: ['~'] }, 'it is the home folder'],
    ['the filesystem root', { targets: ['/'] }, 'it is the filesystem root'],
    ['a personal folder', { targets: ['~/Documents'] }, 'it is the personal folder ~/Documents'],
    ['one bad folder of two', { targets: ['~/dev', '~/gone'] }, '~/gone cannot be a target'],
    ['a folder that holds the home folder', { targets: ['~/..'] }, 'home folder'],
    ['a link to the home folder', { targets: ['~/to-home'] }, 'home folder'],
    ['a link to /', { targets: ['~/to-root'] }, 'filesystem root'],
    ['a link to a personal folder', { targets: ['~/to-documents'] }, 'personal folder'],
    ['a link to itself', { targets: ['~/loop'] }, 'it cannot be read'],
    ['a name with a NUL byte', { targets: ['~/dev\0'] }, 'it cannot be read'],
    // The filesystem would follow the link before the `..`; a run does not.
    ['a folder a run would not find', { targets: ['~/dev/to-src/../lib'] }, 'no such folder'],
    ['a value of the wrong type', { targets: '~/dev' }, 'targets: '],
    ['an empty folder name', { targets: [''] }, 'targets.0: '],
    [
      'a key that is no question',
      { targets: ['~/dev'], idleHours: 0 },
      'idleHours is not a question; have targets',
    ],
    ['a list', ['~/dev'], 'not a JSON object'],
    ['no JSON', '{', 'cannot read the answers in stdin'],
  ])('%s is refused with exit 2, and nothing is saved', async (_what, answers, said) => {
    const m = machine()
    mkdirSync(join(m.home, 'Documents'))
    m.write(join(m.home, 'file'), '')
    mkdirSync(join(m.home, 'work', 'src'), { recursive: true })
    mkdirSync(join(m.home, 'work', 'lib'))
    for (const [link, to] of [
      ['to-home', m.home],
      ['to-root', '/'],
      ['to-documents', join(m.home, 'Documents')],
      ['loop', join(m.home, 'loop')],
      ['dev/to-src', join(m.home, 'work', 'src')],
    ] as const) {
      symlinkSync(to, join(m.home, link))
    }
    const r = await m.answer(answers)
    expect([r.code, r.out]).toEqual([2, ''])
    expect(r.err).toContain(said)
    expect(m.saved()).toBeNull()
  })

  test('an answers file that is not there is refused with exit 2', async () => {
    const r = await machine().run(['setup', '--answers', 'nope.json'])
    expect(r.code).toBe(2)
    expect(r.err).toContain('cannot read the answers')
  })
})

/** Types `typed` at `setup`'s questions, in order; input ends after the last. Keeps what was asked. */
function person(...typed: Array<string | boolean | number[] | (() => string | boolean)>) {
  const asked: string[] = []
  const next = (question: string): string | boolean | number[] => {
    asked.push(question)
    const answer = typed.shift()
    if (answer === undefined) {
      throw new NotInteractiveError('end-of-input', { flag: '--answers <file>' })
    }
    return typeof answer === 'function' ? answer() : answer
  }
  const prompts: Prompts = {
    text: (q) => z.string().parse(next(q)),
    yesNo: (q) => z.boolean().parse(next(q)),
    keep: (q, items) => z.array(z.number()).parse(next(`${q} ${items.join(' ')}`)),
  }
  return { asked, prompts }
}

describe('setup on a terminal', () => {
  test('asks for folders until Enter, shows the change, and saves it on yes', async () => {
    const m = machine({ idleHours: 3 })
    mkdirSync(join(m.home, 'src'))
    const p = person('~/dev', '~/src', '', true)
    const r = await m.run(['setup'], p)
    expect(p.asked).toEqual([
      'A folder (Enter for none):',
      'Another folder (Enter for none):',
      'Another folder (Enter for none):',
      `Save targets to ${m.file}?`,
    ])
    expect(r).toEqual({
      code: 0,
      out: `Saved targets = ["~/dev","~/src"] to ${m.file}\nNext: workstation-cleaner status\n`,
      err: 'targets: Which folders hold your code?\nPlugins such as git, cargo and node look in these.\ntargets will be:\n  ~/dev\n  ~/src\n',
    })
    expect(m.saved()).toEqual({ idleHours: 3, targets: ['~/dev', '~/src'] })
  })

  test.each([
    ['is a link that leads nowhere', null, 'a link to a file that does not exist'],
    ['has a key written twice', '{ "ignore": [], "ignore": [] }', 'Map keys must be unique'],
    ['is not UTF-8', Buffer.from('{ "ignore": ["/caf\xe9"] }', 'latin1'), 'it is not UTF-8 text'],
  ])('a config that %s is refused before the first question: exit 2', async (_what, text, said) => {
    const m = machine()
    mkdirSync(dirname(m.file), { recursive: true })
    if (text === null) symlinkSync('gone.json', m.file)
    else writeFileSync(m.file, text)
    const p = person('~/dev', '', true)
    const r = await m.run(['setup'], p)
    expect([r.code, p.asked]).toEqual([2, []])
    expect(r.err).toContain(said)
  })

  test('--all with a `~` target and no home to stand for it fails before a folder is typed', async () => {
    const m = machine({ targets: ['~/dev'] })
    m.env.XDG_CONFIG_HOME = join(m.home, '.config')
    m.env.HOME = 'rel'
    const p = person([], '/data/src', '', true)
    const r = await m.run(['setup', '--all'], p)
    expect([r.code, p.asked]).toEqual([1, []])
    expect(r.err).toContain('cannot expand `~`')
  })

  test('a refused folder is asked for again and the others stay; one typed twice counts once', async () => {
    const m = machine()
    mkdirSync(join(m.home, 'src'))
    const p = person('dev', '~/dev', '~/gone', '~', '~/src', join(m.home, 'dev'), '', true)
    const r = await m.run(['setup'], p)
    expect(r.code).toBe(0)
    expect(r.err).toContain('dev not added: it is not a full path; start it with / or ~/')
    expect(r.err).toContain('~/gone not added: there is no such folder')
    expect(r.err).toContain('~ not added: it is the home folder')
    expect(r.err).toContain('/dev not added: it is in the list already')
    expect(m.saved()).toEqual({ targets: ['~/dev', '~/src'] })
  })

  test('a folder that cannot be looked at does not lose the ones before it', async () => {
    const m = machine()
    const r = await m.run(['setup'], person('~/dev', `~/${'x'.repeat(5000)}`, '', true))
    expect(r.code).toBe(0)
    expect(r.err).toContain(' not added: it cannot be read')
    expect(m.saved()).toEqual({ targets: ['~/dev'] })
  })

  test('with --config, what it says to run next names that file', async () => {
    const m = machine()
    const file = join(m.home, 'my config.json')
    const flag = ` --config '${file}'`
    const r = await m.run(['setup', '--config', file], person('~/dev', '', true))
    expect(r.out).toContain(`Next: workstation-cleaner status${flag}\n`)
    const again = await m.run(['setup', '--config', file], person())
    expect(again.out).toContain(`workstation-cleaner setup --all${flag} asks again`)
  })

  test('no to the save: nothing is written, exit 0', async () => {
    const m = machine()
    const r = await m.run(['setup'], person('~/dev', '', false))
    expect([r.code, r.out]).toEqual([0, 'Nothing saved\n'])
    expect(existsSync(dirname(m.file))).toBe(false)
  })

  test('no folder: yes declines the question for good, no leaves it open', async () => {
    const m = machine()
    const skip = person('', false)
    expect((await m.run(['setup'], skip)).out).toBe('Nothing saved\n')
    expect(skip.asked[1]).toBe('Keep targets empty and stop asking?')
    expect(m.saved()).toBeNull()

    expect((await m.run(['setup'], person('', true, true))).code).toBe(0)
    expect(m.saved()).toEqual({ targets: [] })
    const after = person()
    expect(await m.run(['setup'], after)).toMatchObject({
      code: 0,
      out: 'Nothing left to ask; workstation-cleaner setup --all asks again\n',
    })
    expect(after.asked).toEqual([])
  })

  test('input that ends before the last answer: exit 1, and nothing is saved', async () => {
    const m = machine()
    for (const p of [person(), person('~/dev'), person('~/dev', '')]) {
      const r = await m.run(['setup'], p)
      expect(r.code).toBe(1)
      expect(r.err).toContain('input ended before one was typed. Pass --answers <file> instead.')
    }
    expect(m.saved()).toBeNull()
  })

  describe('--all, with folders set already', () => {
    // `~/gone` was removed from the disk since it was saved.
    const two = () => {
      const m = machine({ targets: ['~/gone', '~/dev'] })
      mkdirSync(join(m.home, 'src'))
      const all = (...typed: Parameters<typeof person>) => {
        const p = person(...typed)
        return m.run(['setup', '--all'], p).then((r) => ({ ...r, asked: p.asked }))
      }
      return { m, all }
    }

    test('Enter at each question keeps them, and there is nothing to save', async () => {
      const { all } = two()
      for (const typed of [[''], ['~/dev', '']]) {
        const r = await all([0, 1], ...typed)
        expect([r.code, r.out]).toEqual([0, 'Nothing saved\n'])
        expect(r.asked[0]).toBe('Set now. Untick a folder to remove it. ~/gone ~/dev')
        expect(r.asked.slice(1)).toEqual(typed.map(() => 'Another folder (Enter for none):'))
      }
    })

    test('a folder the config names twice is no reason to ask for a save', async () => {
      const m = machine({ targets: ['~/dev', '~/dev/'] })
      const p = person([0], '')
      expect((await m.run(['setup', '--all'], p)).out).toBe('Nothing saved\n')
      expect(p.asked).toEqual([
        'Set now. Untick a folder to remove it. ~/dev',
        'Another folder (Enter for none):',
      ])
    })

    test('a folder the config names twice goes when it is unticked', async () => {
      const m = machine({ targets: ['~/dev', '~/dev/', '~/gone'] })
      expect((await m.run(['setup', '--all'], person([1], '', true))).code).toBe(0)
      expect(m.saved()).toEqual({ targets: ['~/gone'] })
    })

    test('a typed folder is added after the ones set', async () => {
      const { m, all } = two()
      expect((await all([0, 1], '~/src', '', true)).code).toBe(0)
      expect(m.saved()).toEqual({ targets: ['~/gone', '~/dev', '~/src'] })
    })

    test('an unticked folder is removed, alone or while another is added', async () => {
      const { m, all } = two()
      const r = await all([1], '', true)
      expect(r.err).toMatch(/targets will be:\n {2}~\/dev\n$/)
      expect(m.saved()).toEqual({ targets: ['~/dev'] })
      await all([], '~/src', '', true)
      expect(m.saved()).toEqual({ targets: ['~/src'] })
    })

    test('removing every folder asks whether to keep it empty; no changes nothing', async () => {
      const { m, all } = two()
      expect((await all([], '', false)).out).toBe('Nothing saved\n')
      expect(m.saved()).toEqual({ targets: ['~/gone', '~/dev'] })
      const r = await all([], '', true, true)
      expect(r.err).toContain('targets will be: none')
      expect(m.saved()).toEqual({ targets: [] })
    })

    test('no to the save changes nothing', async () => {
      const { m, all } = two()
      expect((await all([1], '~/src', '', false)).out).toBe('Nothing saved\n')
      expect(m.saved()).toEqual({ targets: ['~/gone', '~/dev'] })
    })
  })

  test.each([
    ['edited', { idleHours: 4 }],
    ['removed', null],
  ])('a config %s while it asks: exit 1, and it stays so', async (_what, now) => {
    const m = machine({ idleHours: 3 })
    const edit = () => {
      if (now === null) rmSync(m.file)
      else m.write(m.file, now)
      return true
    }
    const r = await m.run(['setup'], person('~/dev', '', edit))
    expect(r.code).toBe(1)
    expect(r.err).toContain('changed while this ran, so nothing was saved; run it again')
    expect(m.saved()).toEqual(now)
  })

  test('--all with a flag that does not ask: exit 2', async () => {
    for (const flags of [
      ['--format', 'json'],
      ['--answers', '-'],
    ]) {
      const r = await machine().run(['setup', '--all', ...flags], person())
      expect(r.code).toBe(2)
      expect(r.err).toContain('--all is for the terminal')
    }
  })
})

test('setup --help says what leaving a key out means', async () => {
  const r = await machine().run(['setup', '--help'])
  expect(r.code).toBe(0)
  expect(r.out).toContain('A key left out of the answers stays unanswered.')
})

describe('the questions on a real terminal', () => {
  /** The prompts, reading `input` as if typed on a terminal, and what they wrote. */
  function typing(input: string) {
    const { home } = machine()
    const file = join(home, 'typed')
    writeFileSync(file, input)
    const fd = openSync(file, 'r')
    cleanups.push(() => closeSync(fd))
    const wrote: string[] = []
    const early: string[] = []
    const prompts = terminalPrompts({
      flag: '--answers <file>',
      fd,
      isTerminal: true,
      write: (text) => wrote.push(text),
      // Called only where keys typed early are thrown away; null leaves them be.
      stty: () => {
        early.push(wrote.at(-1) ?? '')
        return null
      },
    })
    return { prompts, wrote, early }
  }

  const each: Array<[string, (p: Prompts) => unknown]> = [
    ['a folder', (p) => p.text('A folder', false)],
    ['another folder', (p) => p.text('Another folder', true)],
    ['yes or no', (p) => p.yesNo('Save?')],
    ['the checklist', (p) => p.keep('Set now.', ['~/dev'])],
  ]

  test.each(each)('input that ends at %s fails, and is no answer', (_what, ask) => {
    expect(() => ask(typing('').prompts)).toThrow(NotInteractiveError)
  })

  test('the checklist starts ticked, and a number unticks', () => {
    expect(typing('\n').prompts.keep('Set now.', ['~/a', '~/b'])).toEqual([0, 1])
    expect(typing('1\n\n').prompts.keep('Set now.', ['~/a', '~/b'])).toEqual([1])
  })

  test('folders pasted together all count; keys typed before any other question do not', () => {
    const t = typing('~/a\n~/b\n')
    expect([t.prompts.text('A folder', false), t.prompts.text('Another', true)]).toEqual([
      '~/a',
      '~/b',
    ])
    expect(t.early).toHaveLength(1)
    const save = typing('y\n')
    expect(save.prompts.yesNo('Save?')).toBe(true)
    expect(save.early).toHaveLength(1)
  })
})

describe('what setup refuses', () => {
  // vitest's workers have no terminal.
  test('no terminal and no flag: exit 2, naming both flags', async () => {
    const r = await machine().run(['setup'])
    expect(r.code).toBe(2)
    expect(r.err).toMatch(/--format json.*--answers <file>/)
  })

  test.each([
    ['not JSON', '{ "targets": [], }'],
    ['a misspelt key', '{ "plugins": { "cargo": { "idelHours": 1 } } }'],
  ])('a config that is %s: exit 2, and the file is left alone', async (_what, text) => {
    const m = machine(text)
    for (const r of [
      await m.answer({ targets: ['~/dev'] }),
      await m.run(['setup', '--format', 'json']),
    ]) {
      expect(r.code).toBe(2)
    }
    expect(readFileSync(m.file, 'utf8')).toBe(text)
    expect(readdirSync(dirname(m.file))).toEqual(['config.json'])
  })

  test('an edit saved between the read and the write: exit 1, and the edit stays', async () => {
    const m = machine({ idleHours: 3 })
    const r = await m.run(['setup', '--answers', '-'], {
      readStdin: () => {
        m.write(m.file, { idleHours: 4 })
        return '{"targets": ["~/dev"]}'
      },
    })
    expect(r.code).toBe(1)
    expect(r.err).toContain('changed while this ran, so nothing was saved; run it again')
    expect(m.saved()).toEqual({ idleHours: 4 })
  })

  // A new config here would end clean's refusal to run without the old one's ignore list.
  test('the only config is under the old name: exit 2, and none is made', async () => {
    const m = machine()
    const old = join(m.home, '.config', 'host-cleaner', 'config.json')
    m.write(old, { ignore: ['~/keep'] })
    const r = await m.answer({ targets: ['~/dev'] })
    expect(r.code).toBe(2)
    expect(r.err).toContain(`${old} is not read`)
    expect(r.err).toContain('setup saves nothing until then')
    for (const named of [m.file, '.config/workstation-cleaner/config.json']) {
      const refused = await m.answer({ targets: ['~/dev'] }, '--config', named)
      expect(refused.code).toBe(2)
      expect(refused.err).toContain('move the file there, or name another file with --config')
    }
    expect(m.saved()).toBeNull()
    // Where the filesystem ignores case, this is the default file too.
    const cased = join(m.home, '.config', 'Workstation-Cleaner', 'config.json')
    const ignoresCase = process.platform === 'darwin' || process.platform === 'win32'
    expect((await m.answer({ targets: ['~/dev'] }, '--config', cased)).code).toBe(
      ignoresCase ? 2 : 0,
    )
    // Another file does not stand in for the default one.
    const other = join(m.home, 'other.json')
    expect((await m.answer({ targets: ['~/dev'] }, '--config', other)).code).toBe(0)
  })

  test('root: exit 1', async () => {
    const m = machine()
    const r = await m.run(['setup', '--format', 'json'], { uid: 0 })
    expect(r.code).toBe(1)
    expect(r.err).toContain('refusing to run as root')
  })

  test.each([
    ['a link that leads nowhere', null, 'a link to a file that does not exist'],
    ['not UTF-8', Buffer.from('{ "ignore": ["/caf\xe9"] }', 'latin1'), 'it is not UTF-8 text'],
    ['of a key written twice', '{ "ignore": [], "ignore": [] }', 'Map keys must be unique'],
  ])('a config that is %s: exit 2, for the questions too', async (_what, text, said) => {
    const m = machine()
    mkdirSync(dirname(m.file), { recursive: true })
    if (text === null) symlinkSync('gone.json', m.file)
    else writeFileSync(m.file, text)
    for (const r of [
      await m.answer({ targets: ['~/dev'] }),
      await m.run(['setup', '--format', 'json']),
    ]) {
      expect(r.code).toBe(2)
      expect(r.err).toContain(said)
    }
  })

  test('a link to the default config does not get past the one under the old name', async () => {
    const m = machine()
    m.write(join(m.home, '.config', 'host-cleaner', 'config.json'), {})
    symlinkSync(m.file, join(m.home, 'link.json'))
    const r = await m.answer({ targets: ['~/dev'] }, '--config', join(m.home, 'link.json'))
    expect(r.code).toBe(2)
    expect(existsSync(m.file)).toBe(false)
  })
})

describe('what status says of an unanswered question', () => {
  // No plugins, so a run reads nothing outside the throwaway home.
  const sweep = (m: ReturnType<typeof machine>, ...argv: string[]) => m.run(argv, { plugins: [] })
  const line = (home: string, flags = '') =>
    `workstation-cleaner status: no targets are set, so this run used the folder you are in, ${home}; to choose them, run workstation-cleaner setup${flags}\n`

  test('one line while targets are neither set nor typed; the exit code stays', async () => {
    const m = machine({ idleHours: 3 })
    expect(await sweep(m, 'status')).toMatchObject({ code: 10, err: line(m.home) })
    expect(await sweep(m, 'status', '~/dev')).toMatchObject({ code: 10, err: '' })
  })

  test('with no home and a config named, it names setup with that config', async () => {
    const m = machine()
    const file = join(m.home, 'mine.json')
    m.write(file, {})
    delete m.env.HOME
    const r = await sweep(m, 'status', '--config', file)
    expect(r.err).toContain(line(m.home, ` --config ${file}`))
  })

  test('with something to sweep: the same line, and exit 0', async () => {
    const m = machine()
    const found: Candidate = {
      id: 'p:x',
      kind: 'thing',
      ref: 'x',
      owner: 'p',
      why: 'idle',
      evidence: {},
    }
    const plugin: Plugin = { name: 'p', detect: () => true, discover: () => [found] }
    const r = await m.run(['status'], { plugins: [plugin] })
    expect(r).toMatchObject({ code: 0, err: line(m.home) })
    expect(r.out).toContain('idle')
  })

  test('it stays one line when the folder name holds a line break', async () => {
    const m = machine()
    const odd = join(m.home, 'a\nb')
    mkdirSync(odd)
    const r = await m.run(['status'], { plugins: [] }, odd)
    expect(r.err).toBe(line(join(m.home, 'a b')))
  })

  test('it names the --config file the run read', async () => {
    const m = machine()
    const other = join(m.home, 'c.json')
    m.write(other, {})
    const r = await sweep(m, 'status', '--config', other)
    expect(r.err).toBe(line(m.home, ` --config ${other}`))
  })

  test.each([
    ['an answer', ['~/dev']],
    ['a decline', []],
  ])('%s ends it', async (_what, targets) => {
    const m = machine()
    expect((await m.answer({ targets })).code).toBe(0)
    expect(await sweep(m, 'status')).toMatchObject({ code: 10, err: '' })
    const json = JSON.parse((await sweep(m, 'status', '--format', 'json')).out)
    expect(json.unanswered).toEqual([])
  })

  test('--format json lists it in unanswered, with targets typed too, and prints no line', async () => {
    const m = machine()
    for (const typed of [[], ['~/dev']]) {
      const r = await sweep(m, 'status', '--format', 'json', ...typed)
      expect(r.err).toBe('')
      expect(JSON.parse(r.out)).toMatchObject({ unanswered: ['targets'], warnings: [] })
    }
  })

  test('with only a config that is not read, it does not send the person to setup, which refuses', async () => {
    const m = machine()
    m.write(join(m.home, '.config', 'host-cleaner', 'config.json'), {})
    const r = await sweep(m, 'status')
    expect(r.err).toContain('host-cleaner/config.json')
    expect(r.err).not.toContain('no targets are set')
  })

  test('plan and clean do not say it, and never ask', async () => {
    const m = machine()
    const p = person()
    for (const argv of [['plan'], ['clean'], ['clean', '--dry-run']]) {
      const r = await m.run(argv, { plugins: [], ...p })
      expect(r.err).not.toContain('no targets are set')
    }
    expect(p.asked).toEqual([])
  })
})
