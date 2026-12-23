/**
 * `parseProcArgs` over bytes built here, in the layout the kernel uses. These run on every
 * system and runtime; `live.test.ts` reads the real thing.
 */
import { expect, test } from 'vitest'

import { parseProcArgs } from '../src/index.ts'

const encoder = new TextEncoder()

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

function int32(value: number): Uint8Array {
  const out = new Uint8Array(4)
  new DataView(out.buffer).setInt32(0, value, true)
  return out
}

const strings = (values: string[]) => values.map((v) => encoder.encode(`${v}\0`))

/** The executable path, padded with NULs to a multiple of 8 bytes as the kernel pads it. */
function paddedPath(path: string): Uint8Array {
  const bytes = encoder.encode(path)
  return concat([bytes, new Uint8Array(Math.ceil((bytes.length + 1) / 8) * 8 - bytes.length)])
}

/** The strings the kernel adds after the environment, as a new process has them. */
const KERNEL_STRINGS = [
  // Not a multiple of 8 bytes, so the next string is off a pointer boundary.
  'pfz=0xfffffc000000',
  'stack_guard=0x1f2e3d4c5b6a7988',
  'malloc_entropy=0x1122334455667788,0x99aabbccddeeff00',
  'ptr_munge=0x3',
  'main_stack=0x16f000000,0x800000',
  'executable_file=0x1a01000010,0x787d673f',
]

/**
 * The bytes for one process, laid out as the kernel lays them out.
 *
 * `env: null` is a process whose environment the kernel leaves out: the bytes end at the
 * last argument. Otherwise the environment follows, NULs up to a multiple of 8 bytes, then
 * the kernel's strings. A `new` process has all of those. Once a process has `settled`, its
 * start-up has written NULs over the first three, which is what most reads see.
 */
function procArgs(
  executable: string,
  argv: string[],
  env: string[] | null,
  age: 'new' | 'settled' = 'settled',
): Uint8Array {
  const head = [int32(argv.length), paddedPath(executable)]
  if (env === null) return concat([...head, ...strings(argv)])
  const area = concat([...strings(argv), ...strings(env)])
  const kernel = strings(KERNEL_STRINGS).map((bytes, i) =>
    age === 'settled' && i < 3 ? new Uint8Array(bytes.length) : bytes,
  )
  return concat([
    ...head,
    area,
    new Uint8Array((8 - (area.length % 8)) % 8),
    ...kernel,
    new Uint8Array(5),
  ])
}

test('the executable, each argument whole, and the environment', () => {
  const data = procArgs(
    '/usr/local/bin/node',
    ['node', '-e', 'setTimeout(() => {}, 1000)', 'two  spaces', 'héllo wörld'],
    ['HOME=/Users/me', 'NOTE=a b', 'EQUALS=x=y', 'EMPTY='],
  )
  expect(parseProcArgs(data)).toEqual({
    executable: '/usr/local/bin/node',
    argv: ['node', '-e', 'setTimeout(() => {}, 1000)', 'two  spaces', 'héllo wörld'],
    env: { HOME: '/Users/me', NOTE: 'a b', EQUALS: 'x=y', EMPTY: '' },
  })
})

test('an empty argument is an entry, first, in the middle and last', () => {
  expect(parseProcArgs(procArgs('/bin/tool', ['', 'a', '', 'b', ''], ['A=1']))).toEqual({
    executable: '/bin/tool',
    argv: ['', 'a', '', 'b', ''],
    env: { A: '1' },
  })
})

test('a path of every length mod 8 is followed by the first argument', () => {
  for (let length = 1; length <= 17; length++) {
    const path = '/' + 'p'.repeat(length - 1)
    expect(parseProcArgs(procArgs(path, ['first', 'second'], []))).toEqual({
      executable: path,
      argv: ['first', 'second'],
      env: {},
    })
  }
})

test('bytes that end at the last argument: the environment was left out', () => {
  expect(parseProcArgs(procArgs('/bin/sleep', ['/bin/sleep', '30'], null))).toEqual({
    executable: '/bin/sleep',
    argv: ['/bin/sleep', '30'],
    env: null,
  })
})

test('a process started with no environment has an empty one, not null', () => {
  expect(parseProcArgs(procArgs('/bin/tool', ['tool'], []))?.env).toEqual({})
})

/**
 * What the kernel gives for `argv` and `env` when it leaves the environment out. It ends the
 * bytes by walking the strings: the path with every NUL after it, then as many strings as
 * there are arguments (`sysctl_procargsx`). The NULs after the path include the arguments at
 * the start that are empty.
 */
function cutByKernel(argv: string[], env: string[], age: 'new' | 'settled'): Uint8Array {
  const data = procArgs('/bin/sleep', argv, env, age)
  let at = data.indexOf(0, 4)
  while (data[at] === 0) at++
  for (let i = 0; i < argv.length; i++) at = data.indexOf(0, at) + 1
  return data.subarray(0, at)
}

test('the environment was left out, after empty arguments at the start', () => {
  for (const age of ['new', 'settled'] as const) {
    for (const argv of [['', '30'], ['', '', 'x', ''], [''], ['', '']]) {
      // The bytes run on into one string for each of those, here a variable, or padding and
      // the kernel's own strings. None of it is the environment.
      for (const env of [['SECRET=x', 'B=2', 'C=3'], ['SECRET=xy', 'B=2', 'C=3'], []]) {
        expect(parseProcArgs(cutByKernel(argv, env, age))).toEqual({
          executable: '/bin/sleep',
          argv,
          env: null,
        })
      }
    }
  }
})

test('empty arguments at the start do not hide an environment that is there', () => {
  for (const age of ['new', 'settled'] as const) {
    for (const argv of [['', '30'], ['', '', 'x', ''], [''], ['', '']]) {
      expect(parseProcArgs(procArgs('/bin/tool', argv, ['A=1'], age))).toEqual({
        executable: '/bin/tool',
        argv,
        env: { A: '1' },
      })
      expect(parseProcArgs(procArgs('/bin/tool', argv, [], age))?.env).toEqual({})
    }
  }
})

/** Writes `title` over the arguments and NULs over the rest of them, as libuv does. */
function retitle(data: Uint8Array, executable: string, argv: string[], title: string): Uint8Array {
  const start = 4 + paddedPath(executable).length
  const out = data.slice()
  out.fill(0, start, start + concat(strings(argv)).length)
  out.set(encoder.encode(title), start)
  return out
}

test('a title written over the arguments does not hide the environment', () => {
  const argv = ['node', '/work/cli.js', '--resume', 'two words']
  const env = ['HOME=/Users/me', 'NOTE=a b', 'MallocNanoZone=0']
  for (const age of ['new', 'settled'] as const) {
    for (let length = 0; length < 16; length++) {
      const title = 't'.repeat(length)
      const pad = `PAD=${'x'.repeat(length)}`
      const data = procArgs('/bin/node', argv, [...env, pad], age)
      expect(parseProcArgs(retitle(data, '/bin/node', argv, title))).toEqual({
        executable: '/bin/node',
        argv: [title, '', '', ''],
        env: { HOME: '/Users/me', NOTE: 'a b', MallocNanoZone: '0', PAD: 'x'.repeat(length) },
      })
    }
  }
})

test('a title over the arguments of a process with no environment: still an empty one', () => {
  // Every length mod 8, so the kernel's strings follow the arguments with and without padding.
  for (const age of ['new', 'settled'] as const) {
    for (let length = 0; length < 8; length++) {
      const argv = ['node', '/work/cli.js', 'x'.repeat(length)]
      const data = procArgs('/bin/node', argv, [], age)
      expect(parseProcArgs(retitle(data, '/bin/node', argv, 'title'))?.env).toEqual({})
    }
  }
})

test('no environment, however far start-up has cleared the kernel\u2019s strings', () => {
  // `MallocNanoZone=1` is there for some programs, after `pfz`. Start-up leaves it alone.
  for (const nano of [[], ['MallocNanoZone=1']]) {
    const kernel = strings([KERNEL_STRINGS[0]!, ...nano, ...KERNEL_STRINGS.slice(1)])
    for (let cleared = 0; cleared < kernel.length; cleared++) {
      const left = kernel.map((bytes, i) =>
        i < cleared && !(nano.length > 0 && i === 1) ? new Uint8Array(bytes.length) : bytes,
      )
      // The arguments end off a pointer boundary, then on one.
      for (const args of [['tool'], ['tool', 'ab']]) {
        const area = concat(strings(args))
        const padding = new Uint8Array((8 - (area.length % 8)) % 8)
        const head = [int32(args.length), paddedPath('/bin/tool'), area, padding]
        expect(parseProcArgs(concat([...head, ...left]))?.env).toEqual({})
      }
    }
  }
})

test('a variable that only starts like MallocNanoZone=1, first after a title', () => {
  const data = procArgs('/bin/node', ['node', 'x'], ['MallocNanoZone=10', 'A=1'])
  expect(parseProcArgs(retitle(data, '/bin/node', ['node', 'x'], 't'))?.env).toEqual({
    MallocNanoZone: '10',
    A: '1',
  })
})

test('a process that blanked many arguments keeps its environment', () => {
  const argv = Array.from({ length: 200 }, () => 'a')
  for (const age of ['new', 'settled'] as const) {
    const some = procArgs('/bin/node', argv, ['A=1'], age)
    expect(parseProcArgs(retitle(some, '/bin/node', argv, ''))?.env).toEqual({ A: '1' })
    const none = procArgs('/bin/node', argv, [], age)
    expect(parseProcArgs(retitle(none, '/bin/node', argv, ''))?.env).toEqual({})
  }
})

test('no arguments at all', () => {
  expect(parseProcArgs(procArgs('/bin/tool', [], ['A=1']))).toEqual({
    executable: '/bin/tool',
    argv: [],
    env: { A: '1' },
  })
  expect(parseProcArgs(procArgs('/bin/tool', [], null))).toEqual({
    executable: '/bin/tool',
    argv: [],
    env: null,
  })
})

test('the environment: first value of a repeated name, no entry without a name', () => {
  const data = procArgs('/bin/tool', ['tool'], ['A=first', 'A=second', 'bare', '=nameless', 'B=2'])
  expect(parseProcArgs(data)?.env).toEqual({ A: 'first', B: '2' })
})

test('a name such as __proto__ is an entry like any other', () => {
  const env = parseProcArgs(procArgs('/bin/tool', ['tool'], ['__proto__=x', 'toString=y']))!.env!
  expect(Object.keys(env)).toEqual(['__proto__', 'toString'])
  expect(Object.getPrototypeOf(env)).toBe(Object.prototype)
})

test('the kernel’s own strings after the environment are not part of it', () => {
  const env = parseProcArgs(procArgs('/bin/tool', ['tool'], ['A=1']))!.env!
  expect(Object.keys(env)).toEqual(['A'])
})

test('a new process: the environment ends where the kernel\u2019s strings begin', () => {
  // Every length mod 8, so one of them needs no padding before the kernel's strings.
  for (let length = 0; length < 16; length++) {
    const value = 'x'.repeat(length)
    expect(parseProcArgs(procArgs('/bin/tool', ['tool'], [`A=${value}`], 'new'))?.env).toEqual({
      A: value,
    })
    expect(parseProcArgs(procArgs('/bin/tool', ['tool', value], [], 'new'))?.env).toEqual({})
  }
})

test('a variable named as a kernel string is, off a pointer boundary, a variable', () => {
  // `tool` and `A=1` take 9 bytes, so the next entry does not start on a multiple of 8.
  for (const age of ['new', 'settled'] as const) {
    const data = procArgs('/bin/tool', ['tool'], ['A=1', 'pfz=mine', 'stack_guard=too'], age)
    expect(parseProcArgs(data)?.env).toEqual({ A: '1', pfz: 'mine', stack_guard: 'too' })
  }
})

test('a byte-order mark at the start of an argument or a value is kept', () => {
  const data = procArgs('/bin/tool', ['tool', '\ufeffmarked'], ['A=\ufeffvalue'])
  expect(parseProcArgs(data)).toEqual({
    executable: '/bin/tool',
    argv: ['tool', '\ufeffmarked'],
    env: { A: '\ufeffvalue' },
  })
})

test('a view into a larger buffer is read from its own start', () => {
  const data = procArgs('/bin/tool', ['tool', 'x y'], ['A=1'])
  const larger = new Uint8Array(data.length + 32).fill(0x41)
  larger.set(data, 7)
  expect(parseProcArgs(larger.subarray(7, 7 + data.length))).toEqual({
    executable: '/bin/tool',
    argv: ['tool', 'x y'],
    env: { A: '1' },
  })
})

test('bytes that are not valid UTF-8 read as the replacement character', () => {
  const data = concat([int32(1), paddedPath('/bin/tool'), new Uint8Array([0x61, 0xff, 0x62, 0])])
  expect(parseProcArgs(data)?.argv).toEqual(['a�b'])
})

test('null for bytes of another shape', () => {
  // Too short for the count.
  expect(parseProcArgs(new Uint8Array(3))).toBeNull()
  // A negative count.
  expect(parseProcArgs(concat([int32(-1), paddedPath('/bin/tool')]))).toBeNull()
  // A path with no end.
  expect(parseProcArgs(concat([int32(0), encoder.encode('/bin/tool')]))).toBeNull()
  // Fewer arguments than the count says.
  expect(
    parseProcArgs(concat([int32(3), paddedPath('/bin/tool'), ...strings(['a', 'b'])])),
  ).toBeNull()
  // An argument with no end.
  expect(
    parseProcArgs(concat([int32(1), paddedPath('/bin/tool'), encoder.encode('cut short')])),
  ).toBeNull()
  // Text where the padding after the path must be.
  expect(
    parseProcArgs(concat([int32(1), encoder.encode('/bin/tool\0x'), ...strings(['a'])])),
  ).toBeNull()
})
