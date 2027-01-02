/** `workstation-cleaner setup`: its questions as JSON, the answers it saves, and what it refuses to save. */

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import { captureContext } from '@osdlc/cli-tool'
import { afterEach, describe, expect, test } from 'vitest'

import { main, type MainDeps } from '../src/cli.ts'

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
    async run(argv: string[], deps: MainDeps = {}) {
      const ctx = captureContext({ cwd: home, env })
      const code = await main(argv, ctx, deps)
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

test('setup --help says what leaving a key out means', async () => {
  const r = await machine().run(['setup', '--help'])
  expect(r.code).toBe(0)
  expect(r.out).toContain('A key left out of the answers stays unanswered.')
})

describe('what setup refuses', () => {
  test('neither flag: exit 2, naming both', async () => {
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
