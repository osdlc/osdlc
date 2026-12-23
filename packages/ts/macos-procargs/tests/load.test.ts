/**
 * What `procArgsSupport` and `readProcArgs` do on macOS under each kind of runtime, with
 * `process.platform` and `node:ffi` replaced. These run on every system; `live.test.ts` makes
 * the real call.
 */
import { afterEach, expect, test, vi } from 'vitest'

type Sysctl = (
  name: Int32Array,
  namelen: number,
  oldp: Uint8Array | Int32Array,
  oldlenp: BigUint64Array,
) => number

const ARGMAX = 256

/** The package as it loads on macOS, where `node:ffi` is `ffi`. */
async function loadOnMac(ffi: unknown) {
  vi.resetModules()
  vi.stubGlobal(
    'process',
    Object.create(process, {
      platform: { value: 'darwin' },
      getBuiltinModule: { value: () => ffi },
    }),
  )
  return import('../src/index.ts')
}

/** A `node:ffi` whose `sysctl` answers the size limit, and `data` for pid 42. */
function fakeFfi(data: Uint8Array) {
  const sysctl: Sysctl = (name, namelen, oldp, oldlenp) => {
    expect(namelen).toBe(name.length)
    if (name.join() === '1,8') {
      oldp[0] = ARGMAX
      return 0
    }
    if (name.join() !== '1,49,42') return -1
    ;(oldp as Uint8Array).set(data.subarray(0, Number(oldlenp[0])))
    oldlenp[0] = BigInt(Math.min(data.length, Number(oldlenp[0])))
    return 0
  }
  return { dlopen: () => ({ functions: { sysctl } }) }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

test('without node:ffi: no-ffi, and what each Node.js needs for it', async () => {
  const { procArgsSupport, readProcArgs } = await loadOnMac(undefined)
  const support = procArgsSupport()
  expect(support).toMatchObject({ supported: false, reason: 'no-ffi' })
  // 26.1 to 26.8 have the module behind a flag, so the version alone would mislead there.
  const message = support.supported ? '' : support.message
  expect(message).toMatch(/Node\.js 26\.9 and later have it/)
  expect(message).toMatch(/26\.1 to 26\.8 have it when started with --experimental-ffi/)
  expect(readProcArgs(process.pid)).toBeNull()
})

test('node:ffi that throws: ffi-refused, with what it said', async () => {
  const { procArgsSupport, readProcArgs } = await loadOnMac({
    dlopen: () => {
      throw new Error('Use --allow-ffi')
    },
  })
  expect(procArgsSupport()).toEqual({
    supported: false,
    reason: 'ffi-refused',
    message: 'node:ffi would not call sysctl: Use --allow-ffi',
  })
  expect(readProcArgs(42)).toBeNull()
})

test('a read, a pid the kernel refuses, and data that fills the buffer', async () => {
  const bytes = new TextEncoder().encode(
    '\x02\0\0\0' + '/bin/echo\0\0\0\0\0\0\0' + 'echo\0two words\0',
  )
  const mac = await loadOnMac(fakeFfi(bytes))
  expect(mac.procArgsSupport()).toEqual({ supported: true })
  expect(mac.readProcArgs(42)).toEqual({
    executable: '/bin/echo',
    argv: ['echo', 'two words'],
    env: null,
  })
  expect(mac.readProcArgs(43)).toBeNull()

  const large = new Uint8Array(ARGMAX)
  large.set(bytes)
  expect((await loadOnMac(fakeFfi(large))).readProcArgs(42)).toBeNull()
})
