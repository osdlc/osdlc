/**
 * Secrets that the redactor once let through, for the values that only
 * JavaScript has. The cases both languages share are in the conformance suite.
 */

import { describe, expect, test } from 'vitest'

import { createRedactor } from '../src/redact.ts'

const r = createRedactor({ env: {} })
const json = async (value: unknown) => (await r.redactJson(value)).value
const GONE = '[REDACTED:assigned-secret]'

describe('redactJson', () => {
  test('a BigInt under a secret key is blanked like a number', async () => {
    expect(await json({ password: 12345678n, token_count: 5n, id: 7n })).toEqual({
      password: GONE,
      token_count: '5',
      id: '7',
    })
  })

  test('a boxed primitive is treated as the primitive', async () => {
    expect(
      await json({
        session: new String('abc'),
        password: new String(''),
        token_count: new Number(5),
        secret: Object(12345678n),
      }),
    ).toEqual({ session: GONE, password: '', token_count: 5, secret: GONE })
  })

  test('an array, Set, Map or Date with its own toJSON is written as that says', async () => {
    class Masked extends Array<string> {
      toJSON() {
        return ['masked']
      }
    }
    class MaskedSet extends Set<string> {
      toJSON() {
        return { hidden: this.size }
      }
    }
    class MaskedMap extends Map<string, string> {
      toJSON() {
        return 'masked'
      }
    }
    const day = Object.assign(new Date(0), { toJSON: () => '1970' })
    expect(
      await json({
        a: Masked.from(['made up']),
        s: new MaskedSet(['made up']),
        m: new MaskedMap([['k', 'made up']]),
        day,
      }),
    ).toEqual({ a: ['masked'], s: { hidden: 1 }, m: 'masked', day: '1970' })
  })

  test('a toJSON that a polyfill gave every Map does not hide its secret keys from the walk', async () => {
    const proto = Map.prototype as { toJSON?: unknown }
    proto.toJSON = function (this: Map<unknown, unknown>) {
      return [...this]
    }
    try {
      expect(await json(new Map([['password', 'made up']]))).toEqual({ password: GONE })
    } finally {
      delete proto.toJSON
    }
  })

  test('a toJSON that returns the value itself leaves it to the walk', async () => {
    const same = {
      toJSON() {
        return this
      },
    }
    expect(
      await json({
        list: Object.assign(['a', { password: 'made up' }], same),
        plain: { ...same, token: 'made up', n: 1 },
      }),
    ).toEqual({ list: ['a', { password: GONE }], plain: { token: GONE, n: 1 } })
  })

  test('dates are written as before', async () => {
    expect(await json([new Date(0), new Date(NaN)])).toEqual([
      '1970-01-01T00:00:00.000Z',
      'Invalid Date',
    ])
  })
})
