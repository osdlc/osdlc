/** `redactUrl`, and `redactArgs`: which MCP command arguments read as secrets. */

import { describe, expect, test } from 'vitest'

import { REDACTED, redactArgs, redactUrl } from '../src/read/redact.ts'

describe('redactArgs', () => {
  test('a flag whose name contains token, secret, key, password or auth', () => {
    expect(
      redactArgs(['--auth-token', 'a', '--client-secret=b', '--apikey', 'c', '--auth', 'd']),
    ).toEqual([
      '--auth-token',
      REDACTED,
      `--client-secret=${REDACTED}`,
      '--apikey',
      REDACTED,
      '--auth',
      REDACTED,
    ])
  })

  test('a next arg that starts with -- is another flag and is kept', () => {
    expect(redactArgs(['--token', '--verbose', '--key'])).toEqual(['--token', '--verbose', '--key'])
  })

  test('an Authorization header arg and a Bearer arg', () => {
    expect(
      redactArgs([
        '-H',
        'Authorization: Bearer abc',
        'Bearer xyz',
        '--header=authorization:Basic q',
      ]),
    ).toEqual([
      '-H',
      `Authorization: ${REDACTED}`,
      `Bearer ${REDACTED}`,
      `--header=authorization:${REDACTED}`,
    ])
  })

  test('a header value that holds a line break, and a URL before the header', () => {
    expect(
      redactArgs([
        'Authorization: Bearer made-up\n',
        'Bearer made\nup',
        'Accept: */*\nAuthorization: Basic made-up\r\nX: made-up',
        'https://me:made-up@h.test Authorization: made-up',
      ]),
    ).toEqual([
      `Authorization: ${REDACTED}`,
      `Bearer ${REDACTED}`,
      `Accept: */*\nAuthorization: ${REDACTED}`,
      `https://${REDACTED}@h.test Authorization: ${REDACTED}`,
    ])
  })

  test('the key of KEY=value is all the text before the first =', () => {
    expect(
      redactArgs([
        'X-Api-Key=made-up',
        'api.key=made=up',
        '-token=made-up',
        '-eAPI_KEY=made-up',
        '//registry.test/:_authToken=made-up',
        '1KEY=made-up',
      ]),
    ).toEqual([
      `X-Api-Key=${REDACTED}`,
      `api.key=${REDACTED}`,
      `-token=${REDACTED}`,
      `-eAPI_KEY=${REDACTED}`,
      `//registry.test/:_authToken=${REDACTED}`,
      `1KEY=${REDACTED}`,
    ])
  })

  test('a URL or a header with a secret word before the first = keeps its own rule', () => {
    expect(
      redactArgs(['https://me:made-up@h.test/key?a=made-up', 'Authorization:key-made-up=']),
    ).toEqual([`https://${REDACTED}@h.test/key?a=${REDACTED}`, `Authorization:${REDACTED}`])
  })

  test('an Authorization header written onto its -H flag', () => {
    expect(
      redactArgs(['-HAuthorization: Bearer made-up', '-HAuthorization:token-made-up=']),
    ).toEqual([`-HAuthorization: ${REDACTED}`, `-HAuthorization:${REDACTED}`])
  })

  test('a URL in front of a secret key hides its user part too', () => {
    expect(redactArgs(['//u:made-up@h.test/token=https://x.test'])).toEqual([
      `//${REDACTED}@h.test/token=${REDACTED}`,
    ])
  })

  test('every URL in one arg', () => {
    expect(
      redactArgs(['--servers=https://a:made-up@x.test,https://b:up-made@y.test/?q=z']),
    ).toEqual([`--servers=https://${REDACTED}@x.test,https://${REDACTED}@y.test/?q=${REDACTED}`])
  })

  test('other args are kept', () => {
    expect(redactArgs(['-y', 'pkg', '--port', '80', 'MODE=prod'])).toEqual([
      '-y',
      'pkg',
      '--port',
      '80',
      'MODE=prod',
    ])
  })
})

describe('redactUrl', () => {
  test('a user part that holds an @ is redacted to the last one', () => {
    expect(redactUrl('postgres://me:made@up@h.test/db')).toBe(`postgres://${REDACTED}@h.test/db`)
    expect(redactUrl('https://me@h.test:made-up@x.test')).toBe(`https://${REDACTED}@x.test`)
  })

  test('an @ after the host is kept', () => {
    for (const url of ['https://h.test/@scope/pkg', 'https://h.test/a@b', 'https://h.test#a@b']) {
      expect(redactUrl(url)).toBe(url)
    }
  })
})
