/**
 * Who owns a file or folder on Windows, and who may write to it, read from its NTFS access list.
 * The folder rule (`folders.ts`) asks this where it asks a file's uid and mode on POSIX.
 *
 * Windows PowerShell 5.1, which ships with every supported Windows, reads the lists through .NET.
 * The script names accounts by security identifier (SID), which no system language changes. It
 * calls no cmdlet: `Get-Acl` and `New-Object` live in modules that `powershell.exe` cannot always
 * load when it was started from PowerShell 7, which hands down its own `PSModulePath`.
 */

import { statSync, type Stats } from 'node:fs'
import { win32 } from 'node:path'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'

import { realOr } from './real-path.ts'

/** One entry of an access list that allows something. */
export interface AccessGrant {
  /** Who it allows. */
  sid: string
  /** What it allows, as Windows' access mask. */
  mask: number
}

/** A file's owner and access list, and who asks. */
export interface Access {
  /** The person running pr-update. */
  me: string
  /** Whether that person is an administrator, elevated or not. */
  admin: boolean
  owner: string
  grants: readonly AccessGrant[]
}

/** An {@link Access}, or why it could not be read. */
export type AccessRead = Access | { error: string }

/** Reads the access list of `path`, whose stat is `st`. */
export type ReadAccess = (path: string, st: Stats) => AccessRead

const SYSTEM = 'S-1-5-18'
const ADMINISTRATORS = 'S-1-5-32-544'
const EVERYONE = 'S-1-1-0'
/**
 * Who may write besides the person: the system and administrators, who can change any file
 * anyway, and the two entries that stand for the file's owner (`CREATOR OWNER`, `OWNER RIGHTS`),
 * who is checked on its own.
 */
const TRUSTED: ReadonlySet<string> = new Set([SYSTEM, ADMINISTRATORS, 'S-1-3-0', 'S-1-3-4'])

/** The well-known groups a message names in words; any other account is named by its SID. */
const NAMES: ReadonlyMap<string, string> = new Map([
  [EVERYONE, 'Everyone'],
  ['S-1-5-11', 'Authenticated Users'],
  ['S-1-5-32-545', 'Users'],
])

/** Every right that lets its holder change a file, a folder's entries, or who may do so. */
const WRITE_MASK =
  0x2 | // write data, add a file
  0x4 | // append data, add a folder
  0x10 | // write extended attributes
  0x100 | // write attributes, which can also turn an empty folder into a junction
  0x10000 | // delete it, or move it away
  0x40 | // delete a folder's entries
  0x40000 | // change permissions
  0x80000 | // take ownership
  0x10000000 | // generic all
  0x40000000 // generic write

/** Whether the file belongs to the person: to them, or to Administrators when they are one. */
export function accessOwned(access: Access): boolean {
  // Windows can make Administrators the owner of what an elevated process creates.
  return access.owner === access.me || (access.admin && access.owner === ADMINISTRATORS)
}

/**
 * The accounts other than the person that may write, by SID, each once. An entry that only new
 * files inherit counts too: what is made in the folder would be open to that account.
 */
export function otherWriters(access: Access): string[] {
  const others = access.grants.filter(
    (g) => (g.mask & WRITE_MASK) !== 0 && g.sid !== access.me && !TRUSTED.has(g.sid),
  )
  return [...new Set(others.map((g) => g.sid))]
}

/** The accounts of `sids` for a message: `Users, Everyone`. */
export const writerNames = (sids: readonly string[]): string =>
  sids.map((sid) => NAMES.get(sid) ?? `the account ${sid}`).join(', ')

/**
 * The commands that take `sids`' access away, in order. The first makes the entries the path
 * inherits its own, so that the second can remove them. In one command `icacls` leaves those it
 * inherited. They read the same in `cmd.exe` and PowerShell, but for a path that holds what they
 * expand inside double quotes: `%name%`, or `$name` and a backtick.
 */
export const icaclsFix = (path: string, sids: readonly string[]): [string, string] => [
  `icacls "${path}" /inheritance:d`,
  `icacls "${path}" /remove:g ${sids.map((sid) => `"*${sid}"`).join(' ')}`,
]

/** The variable that hands the script its paths, one a line: no path is ever part of the script. */
const PATHS_ENV = 'PR_UPDATE_ACCESS_PATHS'

/**
 * Prints `me <sid> <is admin>`, then for each path a `path` line and its `owner <sid>` and
 * `ace <type> <mask> <sid>` lines, or an `error` line with the message in base64; fields are
 * split by tabs. Only single quotes, so the argument needs no escaping. An administrator who is
 * not elevated holds the group for denial only, which `Claims` lists and `IsInRole` does not.
 */
const SCRIPT = [
  `$ErrorActionPreference = 'Stop'`,
  `$t = [string][char]9`,
  `$out = [Console]::Out`,
  `$id = [Security.Principal.WindowsIdentity]::GetCurrent()`,
  `$admin = 0`,
  `foreach ($c in $id.Claims) { if ($c.Value -eq '${ADMINISTRATORS}') { $admin = 1 } }`,
  `$out.WriteLine('me' + $t + $id.User.Value + $t + $admin)`,
  `foreach ($p in $env:${PATHS_ENV}.Split([char]10)) {` +
    ` $out.WriteLine('path');` +
    ` try {` +
    ` if ([IO.Directory]::Exists($p)) { $sec = [IO.Directory]::GetAccessControl($p, 'Owner, Access') }` +
    ` else { $sec = [IO.File]::GetAccessControl($p, 'Owner, Access') };` +
    ` $sd = [Security.AccessControl.RawSecurityDescriptor]::new($sec.GetSecurityDescriptorBinaryForm(), 0);` +
    ` $out.WriteLine('owner' + $t + $sd.Owner);` +
    ` if ($null -eq $sd.DiscretionaryAcl) { $out.WriteLine('ace' + $t + 'AccessAllowed' + $t + '-1' + $t + '${EVERYONE}') }` +
    ` else { foreach ($a in $sd.DiscretionaryAcl) { $out.WriteLine('ace' + $t + $a.AceType + $t + $a.AccessMask + $t + $a.SecurityIdentifier) } }` +
    ` } catch { $out.WriteLine('error' + $t + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($_.Exception.Message))) } }`,
].join('; ')

/** Read the script's output for `count` paths. Throws when it is not what the script prints. */
export function parseAccess(stdout: string, count: number): AccessRead[] {
  let me: string | undefined
  let admin = false
  const reads: { owner?: string; grants: AccessGrant[]; error?: string }[] = []
  for (const line of stdout.split(/\r?\n/)) {
    const [kind, a = '', b = '', c = ''] = line.split('\t')
    const at = reads.at(-1)
    if (kind === 'me') {
      me = a
      admin = b === '1'
    } else if (kind === 'path') reads.push({ grants: [] })
    else if (at === undefined) continue
    else if (kind === 'owner') at.owner = a
    // `AccessAllowed`, and its callback and object forms. An entry of a form with no mask or
    // account counts as one that lets anyone do anything.
    else if (kind === 'ace' && a.startsWith('AccessAllowed')) {
      at.grants.push({ mask: b === '' ? -1 : Number(b), sid: c === '' ? EVERYONE : c })
    } else if (kind === 'error') {
      at.error = Buffer.from(a, 'base64').toString('utf8').split(/\r?\n/)[0] ?? ''
    }
  }
  if (me === undefined || me === '' || reads.length !== count) {
    throw new Error('Windows PowerShell did not answer for every path')
  }
  const person = me
  return reads.map(({ owner, grants, error }) => {
    if (error !== undefined) return { error }
    if (owner === undefined || owner === '') return { error: 'it names no owner' }
    return { me: person, admin, owner, grants }
  })
}

/** `powershell.exe` by its full path, so nothing on `PATH` can stand in for it. */
function windowsPowerShell(): CommandRunner {
  const root = process.env['SystemRoot'] ?? 'C:\\Windows'
  return spawnRunner(win32.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'))
}

/**
 * `path` as the script is given it. .NET takes one of 260 characters or more (248 for a folder)
 * only in the `\\?\` form, unless the machine allows long paths.
 */
const scriptPath = (path: string): string =>
  path.length < 248 ? path : win32.toNamespacedPath(path)

/** Reads access lists, several in one call. */
export interface AccessReader {
  read: ReadAccess
  /**
   * Read the lists of `paths` in one call, so the checks that follow start no process each. A
   * path that cannot be stat'ed is passed over: its own check says why.
   */
  readAhead: (paths: readonly string[]) => void
}

/**
 * An {@link AccessReader} over Windows PowerShell. A list is kept until the file's change time
 * moves, which on NTFS a change of owner or permissions does, so a later check in the same run
 * sees a folder that was opened to others in between. A volume that does not move it then (some
 * SMB servers) keeps its first answer for the life of the process. A list that could not be read
 * is not kept.
 *
 * A symbolic link or junction is an error: .NET would answer for what it points at.
 */
export function accessReader(powershell: () => CommandRunner = windowsPowerShell): AccessReader {
  const known = new Map<string, { stamp: string; access: Access }>()
  const stampOf = (st: Stats): string => `${st.dev}:${st.ino}:${st.ctimeMs}`

  const load = (files: readonly { path: string; st: Stats }[]): AccessRead[] => {
    let reads: AccessRead[]
    try {
      const r = powershell().run(['-NoProfile', '-NonInteractive', '-Command', SCRIPT], {
        cwd: process.env['SystemRoot'] ?? process.cwd(),
        env: { [PATHS_ENV]: files.map((f) => scriptPath(f.path)).join('\n') },
        timeoutMs: 60_000,
      })
      if (r.exitCode !== 0) {
        throw new Error(
          (r.error ?? r.stderr.trim().split(/\r?\n/)[0]) || 'Windows PowerShell failed',
        )
      }
      reads = parseAccess(r.stdout, files.length)
    } catch (e) {
      return files.map(() => ({ error: (e as Error).message }))
    }
    files.forEach(({ path, st }, i) => {
      const access = reads[i]
      if (access !== undefined && !('error' in access)) {
        known.set(path, { stamp: stampOf(st), access })
      }
    })
    return reads
  }

  const kept = (path: string, st: Stats): Access | undefined => {
    const k = known.get(path)
    return k?.stamp === stampOf(st) ? k.access : undefined
  }

  return {
    read: (path, st) => {
      if (st.isSymbolicLink()) return { error: 'it is a symbolic link' }
      const name = realOr(path)
      return kept(name, st) ?? load([{ path: name, st }])[0] ?? { error: 'no answer' }
    },
    readAhead: (paths) => {
      const files = new Map<string, Stats>()
      for (const path of paths) {
        try {
          const st = statSync(path)
          const name = realOr(path)
          if (kept(name, st) === undefined) files.set(name, st)
        } catch {
          // Its own check reports it.
        }
      }
      if (files.size > 0) load([...files].map(([path, st]) => ({ path, st })))
    },
  }
}

const machine = accessReader()

/** This machine's access lists. Only for Windows. */
export const readAccess: ReadAccess = machine.read

/** {@link AccessReader.readAhead} of this machine's lists. Does nothing except on Windows. */
export function readAccessAhead(paths: readonly string[]): void {
  if (process.platform === 'win32') machine.readAhead(paths)
}
