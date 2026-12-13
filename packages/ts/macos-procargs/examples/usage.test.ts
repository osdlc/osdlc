/**
 * The README's calls, through the package name: a read of this process where the machine
 * can make one, and a parse of the kernel's bytes, which runs anywhere.
 */
import { expect, test } from 'vitest'

import {
  parseProcArgs,
  procArgsSupport,
  readProcArgs,
  type ProcArgs,
  type ProcArgsSupport,
} from '@osdlc/macos-procargs'

test('ask whether it can read, then read a process', () => {
  const support: ProcArgsSupport = procArgsSupport()
  const own: ProcArgs | null = readProcArgs(process.pid)

  if (!support.supported) {
    // Not macOS, or a Node.js without `node:ffi`: null, and a reason to show.
    expect(own).toBeNull()
    expect(support.message).not.toBe('')
    return
  }
  // `process.argv` is not the same list: Node.js makes its first two entries absolute.
  expect(own?.argv.length).toBeGreaterThan(0)
  expect(own?.env).not.toBeNull()
})

test('parse bytes from the kernel that were fetched some other way', () => {
  // The count of arguments (2, in four bytes), the path padded to 16 bytes, the arguments.
  const bytes = new TextEncoder().encode(
    '\x02\0\0\0' + '/bin/echo\0\0\0\0\0\0\0' + 'echo\0two words\0',
  )
  expect(parseProcArgs(bytes)).toEqual({
    executable: '/bin/echo',
    argv: ['echo', 'two words'],
    // The bytes end at the last argument: the kernel left the environment out.
    env: null,
  })
})
