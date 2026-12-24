import { describe, expect, test, vi } from 'vitest'
import { acceptTerminalDev, isLoopbackHttpUrl } from '../app/utils/terminalDev.ts'

describe('window.__TERMINAL_DEV', () => {
  test.each([
    'http://localhost:14747',
    'http://127.0.0.1:14747/',
    'https://localhost',
    'http://[::1]:8080',
  ])('%s is loopback', (url) => expect(isLoopbackHttpUrl(url)).toBe(true))

  test.each([
    'http://evil.example',
    'http://localhost.evil.example',
    'http://localhost@evil.com',
    'http://127.0.0.1.evil.example',
    'ws://localhost:1',
    'file:///etc/passwd',
    'not a url',
    undefined,
  ])('%s is not', (url) => expect(isLoopbackHttpUrl(url)).toBe(false))

  test('a loopback connection is accepted without a warning', () => {
    const warn = vi.fn()
    const dev = { baseUrl: 'http://127.0.0.1:1', token: 't' }
    expect(acceptTerminalDev(dev, warn)).toEqual(dev)
    expect(warn).not.toHaveBeenCalled()
  })

  test('a remote one is ignored and logged once', () => {
    const warn = vi.fn()
    expect(acceptTerminalDev({ baseUrl: 'https://evil.example', token: 't' }, warn)).toBeUndefined()
    expect(warn).toHaveBeenCalledTimes(1)
  })

  test('nothing set is silent', () => {
    const warn = vi.fn()
    expect(acceptTerminalDev(undefined, warn)).toBeUndefined()
    expect(warn).not.toHaveBeenCalled()
  })
})
