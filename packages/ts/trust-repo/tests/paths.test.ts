/**
 * `../src/paths.ts`. The Windows rules are pure and take `platform`, so they
 * run on every platform. The fs-backed cases use the real platform.
 */

import { afterEach, describe, expect, test } from 'vitest'
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, statSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  expandTilde,
  expandTrustPath,
  normalizeTrustPath,
  pathGlobToRegExp,
  policyDecision,
  resolveExecGate,
  resolveTrustRoot,
  trustStore,
} from '../src/index.ts'

const dirs: string[] = []
function tmp(): string {
  // `.native` gives the long form of a Windows 8.3 name, as the store's resolve does.
  const d = realpathSync.native(mkdtempSync(join(tmpdir(), 'trust-repo-paths-')))
  dirs.push(d)
  return d
}
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

/** A resolver that changes nothing: the Windows cases need no filesystem. */
const asIs = (p: string): string => p

describe('normalizeTrustPath', () => {
  test('on Windows: forward slashes and a lower-case drive letter', () => {
    expect(normalizeTrustPath('C:\\Users\\Me\\Work', 'win32')).toBe('c:/Users/Me/Work')
    expect(normalizeTrustPath('c:/Users/Me/Work', 'win32')).toBe('c:/Users/Me/Work')
    expect(normalizeTrustPath('\\\\server\\share\\x', 'win32')).toBe('//server/share/x')
  })

  test('elsewhere the path is unchanged, backslashes included', () => {
    expect(normalizeTrustPath('/home/Me/a\\b', 'linux')).toBe('/home/Me/a\\b')
    expect(normalizeTrustPath('C:\\x', 'darwin')).toBe('C:\\x')
  })
})

describe('expandTilde', () => {
  test('~ and ~/ expand everywhere; ~\\ only on Windows', () => {
    expect(expandTilde('~', '/home/me', 'linux')).toBe('/home/me')
    expect(expandTilde('~/w', '/home/me', 'linux')).toBe('/home/me/w')
    expect(expandTilde('~\\w', '/home/me', 'linux')).toBe('~\\w')
    expect(expandTilde('~\\w', 'C:\\Users\\me', 'win32')).toBe('C:\\Users\\me\\w')
    expect(expandTilde('~/w', 'C:\\Users\\me', 'win32')).toBe('C:\\Users\\me\\w')
    expect(expandTilde('~other/w', '/home/me', 'linux')).toBe('~other/w')
  })
})

describe('expandTrustPath on Windows', () => {
  const win = { platform: 'win32' as const, resolveRoot: asIs }

  test('~\\ expands and the result is in key form', async () => {
    expect(await expandTrustPath('~\\work\\**', 'C:\\Users\\me', win)).toBe('c:/Users/me/work/**')
    expect(await expandTrustPath('~/work/*', 'C:\\Users\\me', win)).toBe('c:/Users/me/work/*')
  })

  test('a drive-letter pattern matches a root of either drive case and separator', async () => {
    const pattern = await expandTrustPath('D:\\src\\**', 'C:\\Users\\me', win)
    expect(pattern).toBe('d:/src/**')
    const re = pathGlobToRegExp(pattern)
    expect(re.test(normalizeTrustPath('D:\\src\\app', 'win32'))).toBe(true)
    expect(re.test(normalizeTrustPath('d:/src/app', 'win32'))).toBe(true)
    expect(re.test(normalizeTrustPath('C:\\src\\app', 'win32'))).toBe(false)
  })

  test('a glob right after the drive keeps the drive root', async () => {
    expect(await expandTrustPath('C:\\*', 'C:\\Users\\me', win)).toBe('c:/*')
  })

  test('the static prefix goes through the resolver; the glob tail does not', async () => {
    const seen: string[] = []
    const resolveRoot = (p: string): string => {
      seen.push(p)
      return p.replace('c:/Short~1', 'C:\\LongName')
    }
    expect(
      await expandTrustPath('C:\\Short~1\\x\\**', 'C:\\Users\\me', {
        platform: 'win32',
        resolveRoot,
      }),
    ).toBe('c:/LongName/x/**')
    expect(seen).toEqual(['c:/Short~1/x'])
  })
})

describe('expandTrustPath on this platform', () => {
  test('expands a leading ~ against home before resolving', async () => {
    const home = tmp()
    mkdirSync(join(home, 'work'))
    expect(await expandTrustPath('~/work/**', home)).toBe(
      `${await resolveTrustRoot(join(home, 'work'))}/**`,
    )
  })

  test('a pattern with no glob character is resolved outright', async () => {
    const target = tmp()
    expect(await expandTrustPath(target, tmp())).toBe(await resolveTrustRoot(target))
  })

  test('resolves symlinks in the static prefix only', async () => {
    const base = tmp()
    mkdirSync(join(base, 'real'))
    symlinkSync(join(base, 'real'), join(base, 'link'))
    expect(await expandTrustPath(`${base}/link/sub/**`, base)).toBe(
      `${normalizeTrustPath(base)}/real/sub/**`,
    )
  })

  test('a glob at the filesystem root keeps a single slash', async () => {
    if (process.platform === 'win32') return
    expect(await expandTrustPath('/*', '/home/me')).toBe('/*')
    expect(await expandTrustPath('//*', '/home/me')).toBe('/*')
  })

  test('a `..`, `.` or extra `/` after the glob folds as text', async () => {
    const base = tmp()
    const key = normalizeTrustPath(base)
    expect(await expandTrustPath(`${base}/*/../b`, base)).toBe(`${key}/b`)
    expect(await expandTrustPath(`${base}/a/*/../../b`, base)).toBe(`${key}/b`)
    expect(await expandTrustPath(`${base}//a/.//**/`, base)).toBe(`${key}/a/**`)
    // Also what a resolver that folds nothing gives back.
    const opts = { platform: 'linux' as const, resolveRoot: asIs }
    expect(await expandTrustPath('/a/x/../b/./', '/h', opts)).toBe('/a/b')
    expect(await expandTrustPath('/a/x/../b/**', '/h', opts)).toBe('/a/b/**')
  })

  test('a relative pattern resolves against the current directory', async () => {
    const cwd = await resolveTrustRoot('.')
    expect(await expandTrustPath('no-such/**', '/home/me')).toBe(`${cwd}/no-such/**`)
    expect(await resolveTrustRoot('no-such/app/')).toBe(`${cwd}/no-such/app`)
    expect(await resolveTrustRoot('')).toBe(cwd)
  })
})

// On Windows the OS itself folds `..` as text, before it follows a link.
describe.skipIf(process.platform === 'win32')('a `..` after a symlink', () => {
  /** `link` leads to `other/dir`, and `app` is both beside `link` and beside its target. */
  function linked(): string {
    const base = tmp()
    mkdirSync(join(base, 'app'))
    mkdirSync(join(base, 'other', 'dir'), { recursive: true })
    mkdirSync(join(base, 'other', 'app'))
    symlinkSync(join(base, 'other', 'dir'), join(base, 'link'))
    return base
  }

  test('a root is the folder the OS opens', async () => {
    const base = linked()
    const typed = `${base}/link/../app`
    expect(realpathSync.native(typed)).toBe(`${base}/other/app`)
    expect(await resolveTrustRoot(typed)).toBe(`${base}/other/app`)
    // Also once the repository is deleted.
    expect(await resolveTrustRoot(`${base}/link/../gone`)).toBe(`${base}/other/gone`)
    expect(await resolveTrustRoot(`${base}/none/../app`)).toBe(`${base}/app`)
  })

  test('a relative root is, too', async () => {
    const base = linked()
    const up = '../'.repeat(process.cwd().split('/').length)
    expect(await resolveTrustRoot(`${up}${base.slice(1)}/link/../app`)).toBe(`${base}/other/app`)
  })

  test('a pattern follows it the same way', async () => {
    const base = linked()
    expect(await expandTrustPath(`${base}/link/../app/**`, base)).toBe(`${base}/other/app/**`)
    expect(await expandTrustPath(`~/link/../app`, base)).toBe(`${base}/other/app`)
  })
})

/**
 * Makes `good`, and an untrusted `bad` whose folders go deeper than `PATH_MAX`. The kernel opens
 * `bad/evil` as a folder inside `bad`, though its links read as text name `good`, and
 * `bad/s/s/s/out` as `good`.
 */
function foldersDeeperThanPathMax(base: string): void {
  mkdirSync(join(base, 'good'))
  mkdirSync(join(base, 'bad'))
  const script = String.raw`set -e; top=$PWD; d=$(printf 'd%.0s' $(seq 200)); up=$(printf '../%.0s' $(seq 26))
for i in 1 2 3; do mkdir -p $d/$d/$d/$d/$d/$d/$d/$d; ln -s $d/$d/$d/$d/$d/$d/$d/$d s; cd -P s; done
ln -s "$top/../good" out; mkdir -p in/x/y; ln -s in/x/y hop
cd "$top"; mkdir $d/good; ln -s s/s/s/hop/"$up"good evil`
  execFileSync('bash', ['-c', script], { cwd: join(base, 'bad') })
  const id = (path: string) => statSync(join(base, path)).ino
  expect(id('bad/evil')).toBe(id(`bad/${'d'.repeat(200)}/good`))
  expect(id('bad/s/s/s/out')).toBe(id('good'))
}

describe.runIf(process.platform === 'linux')('folders deeper than PATH_MAX', () => {
  test('a root whose real path is too long is refused', async () => {
    const base = realpathSync(tmp())
    try {
      foldersDeeperThanPathMax(base)
      const store = trustStore({ tool: 'tooly', dir: join(base, 'store') })
      await store.trust(join(base, 'good'))
      const typed = `bad/s/s/s/hop/${'../'.repeat(26)}good`
      for (const root of ['bad/evil', typed, 'bad/s/s/s'].map((path) => `${base}/${path}`)) {
        expect(statSync(root).isDirectory()).toBe(true)
        const refused = { name: 'PathError', kind: 'unresolvable' }
        await expect(store.isTrusted(root)).rejects.toMatchObject(refused)
        await expect(store.trust(root)).rejects.toMatchObject(refused)
        await expect(store.untrust(root)).rejects.toMatchObject(refused)
        await expect(resolveExecGate(store, { root, configured: true })).rejects.toMatchObject(
          refused,
        )
      }
      expect(await store.isTrusted(join(base, 'good'))).toBe(true)
      expect(await store.isTrusted(join(base, 'bad'))).toBe(false)
      // One pattern that leads there, or a name no folder can have, matches nothing.
      const paths = [`${base}/bad/evil`, `${base}/${'n'.repeat(300)}/**`, `${base}/other/*`]
      const decide = (root: string) =>
        policyDecision(
          join(base, root),
          { paths, owners: [] },
          { expandPath: (p) => expandTrustPath(p, base) },
        )
      expect(await decide('good')).toEqual({ trusted: false, by: null })
      expect(await decide('other/app')).toMatchObject({ trusted: true, rule: `${base}/other/*` })
    } finally {
      // `rmSync` cannot remove folders this deep.
      execFileSync('rm', ['-rf', join(base, 'bad')])
    }
  })
})
