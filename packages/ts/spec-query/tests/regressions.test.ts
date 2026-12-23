import { describe, expect, test } from 'vitest'

import {
  decode,
  decodeEntries,
  diff,
  encode,
  encodeEntries,
  merge,
  specQueryKeys,
  type CodecOptions,
  type DeepPartial,
} from '../src/index.ts'

const polluted = (): unknown => (({}) as Record<string, unknown>).polluted

describe('declared types are own keys of a known FieldType', () => {
  const defaults = { valueOf: 1, other: 'a' }

  test('an inherited Object.prototype name is not a declared type', () => {
    expect(decode('valueOf=2', defaults)).toEqual({ valueOf: 2, other: 'a' })
    expect(decodeEntries([['valueOf', '2']], defaults)).toEqual({ valueOf: 2, other: 'a' })
    expect(encode({ valueOf: 2, other: 'a' }, defaults)).toBe('valueOf=2')
    expect(specQueryKeys(defaults)).toEqual(['valueOf', 'other'])
  })

  test('a declared value that is not a FieldType is ignored', () => {
    const types = { other: 'nope' } as never
    expect(decode('other=b', defaults, { types })).toEqual({ valueOf: 1, other: 'b' })
  })

  test('an own declaration still wins', () => {
    expect(decode('other=3', { other: null }, { types: { other: 'number' } })).toEqual({ other: 3 })
  })
})

describe('own __proto__ keys are data, never the prototype setter', () => {
  const hostile = (): { __proto__: { polluted: number }; n: number } =>
    JSON.parse('{"__proto__":{"polluted":0},"n":1}')

  test('merge, diff and clone keep Object.prototype', () => {
    const defaults = hostile()
    const patch = JSON.parse('{"__proto__":{"polluted":5},"n":2}') as unknown
    const merged = merge(patch, defaults)
    expect(Object.getPrototypeOf(merged)).toBe(Object.prototype)
    expect(Object.getPrototypeOf((merged as Record<string, unknown>)['__proto__'])).toBe(
      Object.prototype,
    )
    expect(Object.keys(merged)).toEqual(['__proto__', 'n'])
    expect(merged.n).toBe(2)
    expect(polluted()).toBeUndefined()

    const d = diff(JSON.parse('{"__proto__":{"polluted":9},"n":1}') as typeof defaults, defaults)
    expect(Object.getPrototypeOf(d)).toBe(Object.prototype)
    expect(Object.keys(d)).toEqual(['__proto__'])
    expect(polluted()).toBeUndefined()
  })

  test('decode into defaults with a __proto__ field does not pollute', () => {
    const defaults = hostile()
    const decoded = decode('__proto__.polluted=1', defaults, { types: Object.create(null) })
    expect(Object.getPrototypeOf(decoded)).toBe(Object.prototype)
    expect(polluted()).toBeUndefined()
    expect(Object.getOwnPropertyDescriptor(decoded, '__proto__')?.value).toEqual({ polluted: 1 })
  })
})

describe('a lone surrogate is dropped, not thrown on', () => {
  test('value and key', () => {
    expect(encode({ s: '\uD800' }, { s: '' })).toBe('')
    expect(encodeEntries({ s: '\uD800' }, { s: '' })).toEqual([])
    expect(encode({ a: ['x', '\uDC00'] }, { a: [] as string[] })).toBe('')
    expect(encode({ '\uD800': 'x', k: 'y' }, { '\uD800': '', k: '' })).toBe('k=y')
    expect(specQueryKeys({ '\uD800': '', k: '' })).toEqual(['k'])
  })

  test('a well-formed astral character still encodes', () => {
    expect(encode({ s: '😀' }, { s: '' })).toBe('s=%F0%9F%98%80')
  })
})

test('diff compares arrays element by element, so NaN is not null there either', () => {
  expect(diff({ a: [NaN] }, { a: [null] } as unknown as { a: number[] })).toEqual({ a: [NaN] })
  expect(diff({ a: [NaN, -0] }, { a: [NaN, 0] })).toEqual({})
})

describe('non-plain objects are opaque leaves', () => {
  test('diff tells two Dates apart and equal Dates together', () => {
    expect(diff({ d: new Date(1) }, { d: new Date(2) })).toEqual({ d: new Date(1) })
    expect(diff({ d: new Date(1) }, { d: new Date(1) })).toEqual({})
  })

  test('merge copies a Date by reference instead of flattening it', () => {
    const d = new Date(5)
    expect(merge({ d }, { d: new Date(0) }).d).toBe(d)
    expect(merge({}, { d: new Date(0) }).d).toBeInstanceOf(Date)
  })

  test('class instances and Maps are leaves', () => {
    class P {
      x = 1
    }
    // Compared by identity: their JSON form can hide what they hold.
    const p = new P()
    expect(diff({ p }, { p })).toEqual({})
    expect(diff({ p: new P() }, { p })).toEqual({ p: new P() })
    const m = new Map([[1, 2]])
    expect(diff({ m }, { m: new Map([[1, 3]]) }).m).toBe(m)
    expect(diff({ m }, { m })).toEqual({})
    expect(merge({ m }, { m: new Map() }).m).toBe(m)
  })

  test('null-prototype objects are still plain', () => {
    const value = Object.assign(Object.create(null) as object, { a: 1 })
    expect(diff({ o: value }, { o: { a: 2 } })).toEqual({ o: { a: 1 } })
  })
})

describe('decode keeps valid escapes around a malformed one', () => {
  test('a trailing lone percent', () => {
    expect(decode('s=a%20b%', { s: '' })).toEqual({ s: 'a b%' })
  })

  test('a malformed escape in the middle', () => {
    expect(decode('s=a%20%zz%41', { s: '' })).toEqual({ s: 'a %zzA' })
  })

  test('invalid UTF-8 stays literal, ASCII beside it decodes', () => {
    expect(decode('s=%E0%41', { s: '' })).toEqual({ s: '%E0A' })
  })

  test('arrays decode piece by piece', () => {
    expect(decode('t=a%2Cb,c%', { t: [] as string[] })).toEqual({ t: ['a,b', 'c%'] })
  })
})

describe('diff compares scalars by Object.is first', () => {
  test('NaN and Infinity are not null', () => {
    expect(diff({ x: Number.NaN }, { x: null as number | null })).toEqual({ x: Number.NaN })
    expect(diff({ x: Infinity }, { x: null as number | null })).toEqual({ x: Infinity })
    expect(diff({ x: -Infinity }, { x: Infinity })).toEqual({ x: -Infinity })
  })

  test('NaN equals NaN, and 0 equals -0', () => {
    expect(diff({ x: Number.NaN }, { x: Number.NaN })).toEqual({})
    expect(diff({ x: -0 }, { x: 0 })).toEqual({})
  })

  test('a non-finite number is still dropped on encode', () => {
    expect(encode({ x: Number.NaN }, { x: 1 })).toBe('')
  })
})

describe('diff returns a fresh value', () => {
  test('mutating the result leaves the input alone', () => {
    const value = { a: [1], b: { c: [3] } }
    const d = diff(value, { a: [2], b: { c: [4] } })
    d.a!.push(9)
    d.b!.c!.push(9)
    expect(value).toEqual({ a: [1], b: { c: [3] } })
    expect(d.a).not.toBe(value.a)
  })
})

describe('README claims', () => {
  test('[""] and [] share one encoding and both decode to []', () => {
    const defaults = { t: ['x'] }
    expect(encode({ t: [] }, defaults)).toBe('t=')
    expect(encode({ t: [''] }, defaults)).toBe('t=')
    expect(decode('t=', defaults)).toEqual({ t: [] })
  })

  test('numbers are parsed by Number(): hex and exponent forms are accepted', () => {
    const defaults = { n: 0 }
    expect(decode('n=0x10', defaults)).toEqual({ n: 16 })
    expect(decode('n=1e3', defaults)).toEqual({ n: 1000 })
    expect(decode('n=0b11', defaults)).toEqual({ n: 3 })
    expect(decode('n=+5', defaults)).toEqual({ n: 5 })
  })

  test('non-finite and blank numbers fall back to the default', () => {
    const defaults = { n: 7 }
    expect(decode('n=Infinity', defaults)).toEqual({ n: 7 })
    expect(decode('n=NaN', defaults)).toEqual({ n: 7 })
    expect(decode('n=1e999', defaults)).toEqual({ n: 7 })
    expect(decode('n=+', defaults)).toEqual({ n: 7 })
  })

  test('a defaults key that contains a dot collides with the nested path', () => {
    const defaults = { 'a.b': 1, a: { b: 2 } }
    expect(specQueryKeys(defaults)).toEqual(['a.b', 'a.b'])
    // Both fields answer to `a.b`; the later one wins the key.
    expect(decode('a.b=9', defaults)).toEqual({ 'a.b': 1, a: { b: 9 } })
  })
})

describe('encode drops what decode cannot give back', () => {
  test('a null over a non-null default', () => {
    const defaults = { n: 1 as number | null, s: 'a' as string | null }
    expect(encode({ n: null, s: 'b' }, defaults)).toBe('s=b')
    expect(encodeEntries({ n: null, s: null }, defaults)).toEqual([])
    expect(decode(encode({ n: null, s: null }, defaults), defaults)).toEqual(defaults)
  })

  test('a BigInt', () => {
    expect(encode({ n: 10n, k: 'x' } as never, { n: 1, k: '' })).toBe('k=x')
  })

  test('a cyclic value, at a leaf and under a group', () => {
    const cyclic: Record<string, unknown> = { a: 1 }
    cyclic.self = cyclic
    expect(encode({ o: cyclic, k: 'x' } as never, { o: null, k: '' })).toBe('k=x')
    expect(encode({ o: cyclic } as never, { o: { a: 1 } })).toBe('')
    expect(encodeEntries({ o: [cyclic] } as never, { o: [] as string[] })).toEqual([])
  })
})

describe('a duplicate key takes the last value, even one that does not parse', () => {
  const defaults = { n: 1, on: false, ids: [7] }

  test('in a query string', () => {
    expect(decode('n=5&n=x', defaults).n).toBe(1)
    expect(decode('n=5&n=', defaults).n).toBe(1)
    expect(decode('on=1&on=maybe', defaults).on).toBe(false)
    expect(decode('ids=1,2&ids=1,x', defaults).ids).toEqual([7])
    expect(decode('n=x&n=5', defaults).n).toBe(5)
  })

  test('in pairs, as in one pair that holds the repeats', () => {
    const pairs = [
      ['n', '5'],
      ['n', 'x'],
    ] as const
    expect(decodeEntries(pairs, defaults).n).toBe(1)
    expect(decodeEntries([['n', ['5', 'x']]], defaults).n).toBe(1)
  })

  test('a pair with an undefined value counts as absent', () => {
    const pairs = [
      ['n', '5'],
      ['n', undefined],
    ] as const
    expect(decodeEntries(pairs, defaults).n).toBe(5)
  })
})

describe('a type declared for a key whose default is a group', () => {
  interface View {
    sel: string | string[] | { from: number }
    k: string
  }
  const defaults: View = { sel: { from: 0 }, k: '' }

  test('what encode writes, decode reads', () => {
    const options: CodecOptions = { types: { sel: 'string' } }
    const value: View = { sel: 'all', k: 'x' }
    expect(encode(value, defaults, options)).toBe('sel=all&k=x')
    expect(decode('sel=all&k=x', defaults, options)).toEqual(value)
    expect(decodeEntries([['sel', 'all']], defaults, options)).toEqual({ sel: 'all', k: '' })
    expect(decodeEntries([['sel', ['a', 'b']]], defaults, { types: { sel: 'string[]' } })).toEqual({
      sel: ['a', 'b'],
      k: '',
    })
  })

  test('without the key the group comes back, as a copy', () => {
    const decoded = decode('k=x', defaults, { types: { sel: 'string' } })
    expect(decoded).toEqual({ sel: { from: 0 }, k: 'x' })
    expect(decoded.sel).not.toBe(defaults.sel)
  })
})

test('decode leaves the defaults alone', () => {
  const defaults = { g: { n: 1, t: ['a'] } }
  const decoded = decode('g.n=2&g.t=b', defaults)
  decoded.g.t.push('c')
  expect(decoded).toEqual({ g: { n: 2, t: ['b', 'c'] } })
  expect(defaults).toEqual({ g: { n: 1, t: ['a'] } })
})

test('a hole in an array is compared like any other element', () => {
  const holes: number[] = []
  holes.length = 2
  // `toEqual` reads a hole as undefined, so check that the key is there.
  expect(Object.keys(diff({ a: holes }, { a: [1, 2] }))).toEqual(['a'])
  expect(Object.keys(diff({ a: [1, 2] }, { a: holes }))).toEqual(['a'])
  expect(diff({ a: holes }, { a: holes.slice() })).toEqual({})
})

// `pnpm run typecheck` checks these; at run time they only pin the matching values.
describe('DeepPartial matches what diff returns', () => {
  type Id = string & { readonly brand: 'Id' }
  interface Range {
    from: number
    to: number
  }
  interface View {
    range: Range | null
    zoom?: Range
    day: Date
    seen: Map<string, number>
    tags: Set<string>
    label: (n: number) => string
    id: Id
  }
  const defaults: View = {
    range: { from: 0, to: 9 },
    zoom: { from: 0, to: 9 },
    day: new Date(0),
    seen: new Map(),
    tags: new Set(),
    label: String,
    id: 'a' as Id,
  }

  test('a nullable or optional group is partial too', () => {
    const value: View = { ...defaults, range: { from: 0, to: 5 }, zoom: { from: 1, to: 9 } }
    const changed: DeepPartial<View> = { range: { to: 5 }, zoom: { from: 1 } }
    const result = diff(value, defaults)
    expect(result).toEqual(changed)
    // @ts-expect-error `from` did not change, so the type must not promise a number.
    const from: number | null = result.range!.from
    expect(from).toBeUndefined()
  })

  test('a generic caller can set one key, or pass a Partial', () => {
    const setKey = <T extends object, K extends keyof T>(key: K, value: T[K]): DeepPartial<T> => {
      const patch: DeepPartial<T> = {}
      patch[key] = value
      return patch
    }
    const widen = <T extends object>(patch: Partial<T>): DeepPartial<T> => patch
    expect(setKey<View, 'zoom'>('zoom', { from: 1, to: 2 })).toEqual({ zoom: { from: 1, to: 2 } })
    expect(widen<View>({ range: null })).toEqual({ range: null })
  })

  test('an opaque leaf or a branded scalar keeps its own type', () => {
    const value: View = {
      ...defaults,
      day: new Date(1),
      seen: new Map([['a', 1]]),
      tags: new Set(['a']),
      label: (n) => `#${n}`,
      id: 'b' as Id,
    }
    const result = diff(value, defaults)
    const day: Date | undefined = result.day
    const seen: Map<string, number> | undefined = result.seen
    const tags: Set<string> | undefined = result.tags
    const label: ((n: number) => string) | undefined = result.label
    const id: Id | undefined = result.id
    expect(tags).toBe(value.tags)
    expect(label).toBe(value.label)
    expect(id).toBe('b')
    expect(day).toBe(value.day)
    expect(seen).toBe(value.seen)
  })
})

describe('README: what the storage round trip leaves out', () => {
  const back = <T extends object>(value: T, defaults: T): T =>
    merge(diff(value, defaults), defaults)

  test('null over a group, an undefined value, and a key the defaults do not have', () => {
    interface Value {
      g: { a: number } | null
      n: number | undefined
      byId: Record<string, number>
    }
    const defaults: Value = { g: { a: 1 }, n: 1, byId: {} }
    expect(back({ ...defaults, g: null }, defaults)).toEqual(defaults)
    expect(back({ ...defaults, n: undefined }, defaults)).toEqual(defaults)
    expect(back({ ...defaults, byId: { x: 1 } }, defaults)).toEqual(defaults)
  })

  test('merge copies plain data and keeps an opaque default by reference', () => {
    const defaults = { day: new Date(0), t: ['a'] }
    const merged = merge({}, defaults)
    expect(merged.day).toBe(defaults.day)
    expect(merged.t).not.toBe(defaults.t)
  })
})

describe('README: pairs and numbers', () => {
  test('encodeEntries writes no null, and a repeated key arrives as one pair', () => {
    const defaults = { scope: null as string | null, kinds: [] as string[] }
    expect(encodeEntries({ scope: null, kinds: [] }, defaults)).toEqual([])
    const params = new URLSearchParams('kinds=a%2Cb&kinds=c')
    // Separate pairs with one key: the last one wins.
    expect(decodeEntries(params, defaults).kinds).toEqual(['c'])
    const group = (from: URLSearchParams) =>
      [...new Set(from.keys())].map((key) => {
        const values = from.getAll(key)
        return [key, values.length > 1 ? values : values[0]] as const
      })
    expect(decodeEntries(group(params), defaults).kinds).toEqual(['a,b', 'c'])
    const joined = new URLSearchParams('kinds=a,b')
    expect(decodeEntries(group(joined), defaults).kinds).toEqual(['a', 'b'])
  })

  test('the plus of an exponent is escaped, and a bare one reads as a space', () => {
    expect(encode({ n: 1e21 }, { n: 0 })).toBe('n=1e%2B21')
    expect(decode('n=1e%2B21', { n: 0 })).toEqual({ n: 1e21 })
    expect(decode('n=1e+21', { n: 0 })).toEqual({ n: 0 })
    expect(decode('n=1e21', { n: 0 })).toEqual({ n: 1e21 })
  })
})

test('an array inside a repeated key is no value, even one that holds itself', () => {
  const loop: unknown[] = []
  loop.push(loop)
  expect(decodeEntries([['n', loop]], { n: 1 })).toEqual({ n: 1 })
  expect(decodeEntries([['n', [['5']]]], { n: 1 })).toEqual({ n: 1 })
  expect(decodeEntries([['t', loop]], { t: ['a'] })).toEqual({ t: ['a'] })
})
