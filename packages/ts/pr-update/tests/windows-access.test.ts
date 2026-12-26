import {
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  type Stats,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, win32 } from 'node:path'

import { runChecked, spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { afterEach, beforeEach, describe, expect, test } from 'vitest'

import { folderProblem, foldersProblem, ownedByMe, placeProblem } from '../src/folders.ts'
import { realOr } from '../src/real-path.ts'
import {
  accessOwned,
  accessReader,
  otherWriters,
  parseAccess,
  type Access,
  type AccessRead,
} from '../src/windows-access.ts'

const ME = 'S-1-5-21-1-2-3-1001'
const SYSTEM = 'S-1-5-18'
const ADMINS = 'S-1-5-32-544'
const USERS = 'S-1-5-32-545'
const FULL = 0x1f01ff
const MODIFY = 0x1301bf
const READ = 0x1200a9

/** A folder under the user profile, with the permissions Windows gives it. */
const profile: Access = {
  me: ME,
  admin: false,
  owner: ME,
  grants: [SYSTEM, ADMINS, ME].map((sid) => ({ sid, mask: FULL })),
}

let scratch: string
beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'pr-update-access-'))
})
afterEach(() => rmSync(scratch, { recursive: true, force: true }))

describe('the rule', () => {
  const problem = (access: AccessRead) =>
    folderProblem('C:\\d', {} as Stats, () => !('error' in access) && accessOwned(access), {
      platform: 'win32',
      access: () => access,
    })

  test('a folder of the profile passes, and others may read it', () => {
    expect(problem(profile)).toBeNull()
    expect(
      problem({ ...profile, grants: [...profile.grants, { sid: USERS, mask: READ }] }),
    ).toBeNull()
  })

  test.each([
    ['Users', USERS],
    ['Authenticated Users', 'S-1-5-11'],
    ['Everyone', 'S-1-1-0'],
    ['the account S-1-5-21-1-2-3-1002', 'S-1-5-21-1-2-3-1002'],
  ])('one %s can write to is refused, with the commands that fix it', (name, sid) => {
    expect(problem({ ...profile, grants: [...profile.grants, { sid, mask: MODIFY }] })).toEqual({
      problem: `C:\\d can be written by ${name}`,
      fix: `run \`icacls "C:\\d" /inheritance:d\`, then \`icacls "C:\\d" /remove:g "*${sid}"\`, or use a folder under your user profile`,
    })
  })

  test.each([
    ['add a file', 0x2],
    ['add a folder', 0x4],
    ['write extended attributes', 0x10],
    ['delete entries', 0x40],
    ['write attributes', 0x100],
    ['delete it', 0x10000],
    ['change permissions', 0x40000],
    ['take ownership', 0x80000],
    ['generic all', 0x10000000],
    ['generic write', 0x40000000],
    ['everything', -1],
  ])('the right to %s is a right to write', (_, mask) => {
    expect(otherWriters({ ...profile, grants: [{ sid: USERS, mask }] })).toEqual([USERS])
  })

  test('the entries that stand for the owner are not others, and an account is named once', () => {
    const grants = ['S-1-3-0', 'S-1-3-4', USERS, USERS].map((sid) => ({ sid, mask: FULL }))
    expect(otherWriters({ ...profile, grants })).toEqual([USERS])
  })

  test("another user's folder is refused, and Administrators' only for someone who is not one", () => {
    const refused = { problem: 'C:\\d belongs to another user' }
    expect(problem({ ...profile, owner: 'S-1-5-21-1-2-3-1002' })).toEqual(refused)
    expect(problem({ ...profile, owner: ADMINS })).toEqual(refused)
    expect(problem({ ...profile, owner: ADMINS, admin: true })).toBeNull()
  })

  test('a list that cannot be read is a problem, with its error', () => {
    const found = problem({ error: 'Access is denied.' })
    expect(found?.problem).toBe('the access list of C:\\d cannot be read (Access is denied.)')
    expect(found?.readError).toBeInstanceOf(Error)
  })
})

/** What the script prints for one folder of the profile. */
const answer = [
  'path',
  `owner\t${ME}`,
  `ace\tAccessAllowed\t${FULL}\t${ME}`,
  `ace\tAccessDenied\t${FULL}\t${USERS}`,
]

describe('parseAccess', () => {
  test('reads each path, passing over what is denied', () => {
    const denied = Buffer.from('Zugriff verweigert ü').toString('base64')
    const out = [`me\t${ME}\t1`, ...answer, 'path', `error\t${denied}`, ''].join('\r\n')
    expect(parseAccess(out, 2)).toEqual([
      { me: ME, admin: true, owner: ME, grants: [{ sid: ME, mask: FULL }] },
      { error: 'Zugriff verweigert ü' },
    ])
  })

  test('an entry with no mask or account lets anyone do anything', () => {
    const out = [`me\t${ME}\t0`, 'path', `owner\t${ME}`, 'ace\tAccessAllowedCompound\t\t'].join(
      '\n',
    )
    const [access] = parseAccess(out, 1)
    expect(otherWriters(access as Access)).toEqual(['S-1-1-0'])
  })

  test('a missing answer is an error', () => {
    expect(() => parseAccess(`me\t${ME}\t0`, 1)).toThrow('did not answer for every path')
    expect(() => parseAccess(answer.join('\n'), 1)).toThrow('did not answer for every path')
    expect(parseAccess(`me\t${ME}\t0\npath`, 1)).toEqual([{ error: 'it names no owner' }])
  })
})

describe('accessReader', () => {
  let asked: string[][]
  let exitCode: number
  const powershell: CommandRunner = {
    binary: 'powershell.exe',
    run: (_argv, opts) => {
      const paths = String(opts.env?.['PR_UPDATE_ACCESS_PATHS']).split('\n')
      asked.push(paths)
      const stdout = [`me\t${ME}\t0`, ...paths.flatMap(() => answer)].join('\r\n')
      return { exitCode, stdout, stderr: exitCode === 0 ? '' : 'broken\r\nat line 1' }
    },
  }
  beforeEach(() => {
    asked = []
    exitCode = 0
  })

  test('paths read ahead are asked for in one call, and not again', () => {
    const reader = accessReader(() => powershell)
    const [a, b] = [join(scratch, 'a'), join(scratch, 'b')]
    mkdirSync(a)
    mkdirSync(b)
    reader.readAhead([a, b, join(scratch, 'missing')])
    expect(asked).toEqual([[realOr(a), realOr(b)]])
    expect(reader.read(a, statSync(a))).toMatchObject({ owner: ME })
    reader.readAhead([a, b])
    expect(asked).toHaveLength(1)
  })

  test('a path too long for .NET is handed over in the form it takes', () => {
    const dir = join(scratch, ...Array.from({ length: 5 }, () => 'd'.repeat(60)))
    mkdirSync(dir, { recursive: true })
    accessReader(() => powershell).read(dir, statSync(dir))
    expect(asked).toEqual([[win32.toNamespacedPath(realOr(dir))]])
  })

  test('a file that changed is read again', () => {
    const reader = accessReader(() => powershell)
    const st = statSync(scratch)
    reader.read(scratch, st)
    reader.read(scratch, st)
    expect(asked).toHaveLength(1)
    reader.read(scratch, Object.assign(Object.create(st) as Stats, { ctimeMs: st.ctimeMs + 1 }))
    expect(asked).toHaveLength(2)
  })

  test('a failed call is an error, and is not kept', () => {
    const reader = accessReader(() => powershell)
    exitCode = 1
    expect(reader.read(scratch, statSync(scratch))).toEqual({ error: 'broken' })
    exitCode = 0
    expect(reader.read(scratch, statSync(scratch))).toMatchObject({ owner: ME })
  })
})

describe('what cannot be read', () => {
  test('a program that does not start is an error with its reason', () => {
    const missing = accessReader(() => ({
      binary: 'powershell.exe',
      run: () => ({ exitCode: 127, stdout: '', stderr: '', error: 'spawn ENOENT' }),
    }))
    expect(missing.read(scratch, statSync(scratch))).toEqual({ error: 'spawn ENOENT' })
  })

  test('a link is an error, and nothing is asked about what it points at', () => {
    const link = join(scratch, 'link')
    symlinkSync(scratch, link, 'junction')
    const reader = accessReader(() => {
      throw new Error('not to be asked')
    })
    expect(reader.read(link, lstatSync(link))).toEqual({ error: 'it is a symbolic link' })
  })

  test('a link is refused as a place, before its owner is asked', () => {
    const link = join(scratch, 'link')
    symlinkSync(scratch, link, 'junction')
    const root = realOr(scratch)
    const at = join(root, 'link')
    const why = placeProblem(
      root,
      at,
      (st) => {
        if (st.isSymbolicLink()) throw new Error('asked about the link')
        return true
      },
      { platform: 'win32', access: () => profile },
    )
    expect(why).toBe(`${at} is a symbolic link`)
  })
})

describe.runIf(process.platform === 'win32')('real access lists', () => {
  const icacls = spawnRunner('icacls')
  /** What the message says to run. */
  const fix = (dir: string): void => {
    runChecked(icacls, [dir, '/inheritance:d'], { cwd: scratch })
    runChecked(icacls, [dir, '/remove:g', `*${USERS}`], { cwd: scratch })
  }

  test('a new folder passes; opened to Users it is refused, until the named fix is run', () => {
    const dir = join(realOr(scratch), "it's a folder ü")
    mkdirSync(dir)
    expect(ownedByMe(statSync(dir), dir)).toBe(true)
    expect(foldersProblem(dir, [])).toBeNull()

    runChecked(icacls, [dir, '/grant', `*${USERS}:(OI)(CI)M`], { cwd: scratch })
    const found = foldersProblem(dir, [])
    expect(found?.problem).toBe(`${dir} can be written by Users`)
    expect(found?.fix).toContain(`\`icacls "${dir}" /inheritance:d\``)
    expect(found?.fix).toContain(`\`icacls "${dir}" /remove:g "*${USERS}"\``)

    fix(dir)
    expect(foldersProblem(dir, [])).toBeNull()
  })

  test('a folder whose path is longer than 260 characters is read', () => {
    const dir = join(realOr(scratch), ...Array.from({ length: 6 }, () => 'd'.repeat(50)))
    mkdirSync(dir, { recursive: true })
    expect(foldersProblem(dir, [])).toBeNull()
  })

  test('access that a folder inherits is seen, and the fix takes it away', () => {
    const above = join(realOr(scratch), 'above')
    mkdirSync(above)
    runChecked(icacls, [above, '/grant', `*${USERS}:(OI)(CI)(IO)M`], { cwd: scratch })
    const dir = join(above, 'dir')
    mkdirSync(dir)
    expect(foldersProblem(dir, [])?.problem).toBe(`${dir} can be written by Users`)
    fix(dir)
    expect(foldersProblem(dir, [])).toBeNull()
  })
})
