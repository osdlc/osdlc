/**
 * resolveRoots and defaultRoots: each case of D-ZVIA's table, and the home
 * directory stop.
 */

import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { Git } from '@osdlc/typed-git'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { REPOSITORIES_ENV, defaultRoots, resolveRoots } from '../src/repositories.ts'
import { makeSandbox, type Sandbox } from './helpers.ts'

const { major, minor } = new Git(tmpdir()).version()
const gitHasSafeBareRepository = major > 2 || (major === 2 && minor >= 38)

let sb: Sandbox
beforeEach(() => {
  sb = makeSandbox()
})
afterEach(() => sb.cleanup())

const dir = (path: string): string => {
  mkdirSync(path, { recursive: true })
  return path
}

describe('resolveRoots, from repositories.yaml', () => {
  test('an absolute root is a root, and ~ expands against the home directory', () => {
    const abs = dir(join(sb.root, 'srv', 'repos'))
    const dev = dir(join(sb.home, 'dev'))
    sb.writeFile(`roots:\n  - ${abs}\n  - ~/dev\n  - '~'\n`)
    expect(resolveRoots(sb.opts)).toEqual({
      roots: [abs, dev, sb.home],
      source: 'file',
      file: sb.file,
    })
    expect(sb.warnings).toEqual([])
  })

  test('a relative root is dropped, with a warning that names the file', () => {
    const dev = dir(join(sb.home, 'dev'))
    sb.writeFile('roots:\n  - dev/repos\n  - ~/dev\n  - ~someone/dev\n')
    expect(resolveRoots(sb.opts).roots).toEqual([dev])
    expect(sb.warnings).toEqual([
      `${sb.file}: root 'dev/repos' is not an absolute path; ignored`,
      `${sb.file}: root '~someone/dev' is not an absolute path; ignored`,
    ])
  })

  test('a root that does not exist is skipped silently', () => {
    const dev = dir(join(sb.home, 'dev'))
    sb.writeFile(`roots:\n  - ${join(sb.root, 'other-machine')}\n  - ~/dev\n`)
    expect(resolveRoots(sb.opts).roots).toEqual([dev])
    expect(sb.warnings).toEqual([])
  })

  test('a root listed twice is searched once', () => {
    const dev = dir(join(sb.home, 'dev'))
    sb.writeFile(`roots:\n  - ~/dev\n  - ${dev}/\n`)
    expect(resolveRoots(sb.opts).roots).toEqual([dev])
  })

  test('roots: [] scans nothing, even for a caller with a checkout', () => {
    const checkout = sb.checkout('dev/widgets', 'git@github.com:acme/widgets.git')
    sb.writeFile('roots: []\n')
    expect(resolveRoots({ ...sb.opts, caller: checkout.dir })).toEqual({
      roots: [],
      source: 'file',
      file: sb.file,
    })
  })

  test('no file gives the default roots', () => {
    const checkout = sb.checkout('dev/widgets', 'git@github.com:acme/widgets.git')
    expect(resolveRoots({ ...sb.opts, caller: checkout.dir })).toEqual({
      roots: [join(sb.home, 'dev')],
      source: 'default',
      file: sb.file,
    })
  })

  test('a file without roots gives the default roots', () => {
    const checkout = sb.checkout('dev/widgets', 'git@github.com:acme/widgets.git')
    sb.writeFile('# nothing here yet\n')
    const resolved = resolveRoots({ ...sb.opts, caller: checkout.dir })
    expect(resolved.source).toBe('default')
    expect(resolved.roots).toEqual([join(sb.home, 'dev')])
  })

  test('an invalid roots is reported, naming the file, and the defaults apply', () => {
    sb.writeFile('roots: ~/dev\n')
    const resolved = resolveRoots(sb.opts)
    expect(resolved).toEqual({ roots: [], source: 'default', file: sb.file })
    expect(sb.warnings).toHaveLength(1)
    expect(sb.warnings[0]).toMatch(new RegExp(`^${escape(sb.file)}: roots: .*using the default`))
  })

  test('OSDLC_REPOSITORIES points at another file', () => {
    const other = join(sb.root, 'other.yaml')
    vi.stubEnv(REPOSITORIES_ENV, other)
    expect(resolveRoots(sb.opts)).toEqual({ roots: [], source: 'default', file: other })
  })

  test('a relative OSDLC_REPOSITORIES throws', () => {
    vi.stubEnv(REPOSITORIES_ENV, './repositories.yaml')
    expect(() => resolveRoots(sb.opts)).toThrow(/must be an absolute path/)
  })
})

describe('defaultRoots', () => {
  const origin = 'git@github.com:acme/widgets.git'
  const roots = (caller: string | undefined) => defaultRoots({ ...sb.opts, caller })

  test('the directory that holds the caller main checkout', () => {
    const checkout = sb.checkout('dev/repos/widgets', origin)
    expect(roots(checkout.dir)).toEqual([join(sb.home, 'dev', 'repos')])
  })

  test('the directory above, when the holder is named after the origin owner', () => {
    const checkout = sb.checkout('dev/acme/widgets', origin)
    expect(roots(checkout.dir)).toEqual([join(sb.home, 'dev')])
  })

  test('the owner is compared in any letter case', () => {
    const checkout = sb.checkout('dev/ACME/widgets', origin)
    expect(roots(checkout.dir)).toEqual([join(sb.home, 'dev')])
  })

  test('the owner comes through an SSH alias', () => {
    const checkout = sb.checkout('dev/acme/widgets', 'git@github-work:acme/widgets.git')
    const resolveAlias = vi.fn((alias: string) => (alias === 'github-work' ? 'github.com' : null))
    expect(defaultRoots({ ...sb.opts, caller: checkout.dir, resolveAlias })).toEqual([
      join(sb.home, 'dev'),
    ])
    expect(resolveAlias).toHaveBeenCalledWith('github-work')
  })

  test('a holder not named after the owner stays', () => {
    const checkout = sb.checkout('dev/other/widgets', origin)
    expect(roots(checkout.dir)).toEqual([join(sb.home, 'dev', 'other')])
  })

  test('no origin: no step up', () => {
    const checkout = sb.checkout('dev/acme/widgets')
    expect(roots(checkout.dir)).toEqual([join(sb.home, 'dev', 'acme')])
  })

  test('a caller inside a linked worktree resolves to its main checkout', () => {
    const checkout = sb.checkout('dev/acme/widgets', origin)
    checkout.commit('first')
    const worktree = join(sb.root, 'worktrees', 'widgets-feature')
    checkout.git.worktreeAdd(worktree, { branch: 'feature' })
    expect(roots(worktree)).toEqual([join(sb.home, 'dev')])
  })

  test('a caller in a worktree of a bare store resolves to the store folder', () => {
    const seed = sb.checkout('../seed/widgets')
    seed.commit('first')
    const store = join(sb.home, 'dev', 'acme', 'widgets')
    dir(store)
    new Git(store).clone(seed.dir, '.bare', { bare: true, quiet: true })
    writeFileSync(join(store, '.git'), 'gitdir: ./.bare\n')
    const bare = new Git(join(store, '.bare'))
    bare.configSet('remote.origin.url', origin)
    bare.worktreeAdd(join(store, 'main'))
    // The store folder's holder is named after the owner, so it steps up as a checkout's would.
    expect(roots(join(store, 'main'))).toEqual([join(sb.home, 'dev')])
    expect(roots(dir(join(store, 'main', 'src')))).toEqual([join(sb.home, 'dev')])
    expect(roots(store)).toEqual([join(sb.home, 'dev')])
  })

  // git reads safe.bareRepository from 2.38 on.
  test.skipIf(!gitHasSafeBareRepository)(
    'safe.bareRepository=explicit: none for a caller in the bare store itself',
    () => {
      const seed = sb.checkout('../seed/widgets')
      seed.commit('first')
      const store = dir(join(sb.home, 'dev', 'acme', 'widgets'))
      new Git(store).clone(seed.dir, '.bare', { bare: true, quiet: true })
      writeFileSync(join(store, '.git'), 'gitdir: ./.bare\n')
      const bare = new Git(join(store, '.bare'))
      bare.configSet('remote.origin.url', origin)
      bare.worktreeAdd(join(store, 'main'))
      const callers = [
        store,
        join(store, 'main'),
        join(store, '.bare'),
        join(store, '.bare', 'refs'),
      ]
      const dev = [join(sb.home, 'dev')]
      expect(callers.map(roots)).toEqual([dev, dev, dev, dev])
      writeFileSync(join(sb.root, 'gitconfig'), '[safe]\n\tbareRepository = explicit\n')
      expect(callers.map(roots)).toEqual([dev, dev, [], []])
    },
  )

  test('a caller in a worktree of a bare store with no .git file resolves, not throws', () => {
    const seed = sb.checkout('../seed/widgets')
    seed.commit('first')
    const store = join(sb.home, 'dev', 'acme', 'widgets')
    dir(store)
    new Git(store).clone(seed.dir, '.bare', { bare: true, quiet: true })
    const bare = new Git(join(store, '.bare'))
    bare.configSet('remote.origin.url', origin)
    bare.worktreeAdd(join(store, 'main'))
    expect(roots(join(store, 'main'))).toEqual([join(sb.home, 'dev')])
  })

  test('a repository around a store folder with no .git file does not name the owner', () => {
    sb.checkout('', 'git@github.com:me/dotfiles.git')
    const seed = sb.checkout('../seed/widgets')
    seed.commit('first')
    // The store folder is no repository, so git run in it answers with the one at home.
    const bareStore = (rel: string) => {
      const store = dir(join(sb.home, rel))
      new Git(store).clone(seed.dir, '.bare', { bare: true, quiet: true })
      const bare = new Git(join(store, '.bare'))
      bare.configSet('remote.origin.url', origin)
      bare.worktreeAdd(join(store, 'main'))
      return join(store, 'main')
    }
    expect(roots(bareStore('dev/acme/widgets'))).toEqual([join(sb.home, 'dev')])
    expect(roots(bareStore('dev/me/widgets'))).toEqual([join(sb.home, 'dev', 'me')])
  })

  // git before 2.49 lists such a store as an ordinary worktree; a newer git lists it as bare.
  test('a bare store whose core.bare is in config.worktree still counts as its folder', () => {
    const seed = sb.checkout('../seed/widgets')
    seed.commit('first')
    const store = dir(join(sb.home, 'dev', 'acme', 'widgets'))
    new Git(store).clone(seed.dir, '.bare', { bare: true, quiet: true })
    const bare = new Git(join(store, '.bare'))
    bare.configSet('remote.origin.url', origin)
    bare.worktreeAdd(join(store, 'main'))
    // What `git sparse-checkout` does on its first use in a worktree.
    bare.configSet('extensions.worktreeConfig', 'true')
    bare.configUnsetAll('core.bare')
    writeFileSync(join(store, '.bare', 'config.worktree'), '[core]\n\tbare = true\n')
    expect(roots(join(store, 'main'))).toEqual([join(sb.home, 'dev')])
  })

  test('a caller that is a file in the checkout', () => {
    const checkout = sb.checkout('dev/acme/widgets', origin)
    const file = join(checkout.dir, 'config.yaml')
    writeFileSync(file, '')
    expect(roots(file)).toEqual([join(sb.home, 'dev')])
    writeFileSync(join(sb.home, 'loose.txt'), '')
    expect(roots(join(sb.home, 'loose.txt'))).toEqual([])
  })

  test('a caller deeper inside the checkout', () => {
    const checkout = sb.checkout('dev/acme/widgets', origin)
    const sub = dir(join(checkout.dir, 'src', 'lib'))
    expect(roots(sub)).toEqual([join(sb.home, 'dev')])
  })

  test('a checkout directly in the home directory keeps the home directory', () => {
    const checkout = sb.checkout('widgets', origin)
    expect(roots(checkout.dir)).toEqual([sb.home])
  })

  test('an owner directory directly in the home directory does not step up to it', () => {
    const checkout = sb.checkout('acme/widgets', origin)
    expect(roots(checkout.dir)).toEqual([join(sb.home, 'acme')])
  })

  test('a checkout that is the home directory gives no default root', () => {
    sb.checkout('', origin)
    expect(roots(sb.home)).toEqual([])
    expect(roots(dir(join(sb.home, 'notes')))).toEqual([])
  })

  test('a checkout that holds the home directory gives no default root', () => {
    const checkout = sb.checkout('../outer', origin)
    const home = dir(join(checkout.dir, 'me'))
    expect(defaultRoots({ ...sb.opts, home, caller: checkout.dir })).toEqual([])
  })

  test('a checkout beside the home directory gives none: its holder is above home', () => {
    // home is <root>/home, so <root>/widgets is held by <root>, the home's parent.
    const checkout = sb.checkout('../widgets', origin)
    expect(roots(checkout.dir)).toEqual([])
  })

  test('a checkout outside the home directory steps up as usual', () => {
    const checkout = sb.checkout('../srv/acme/widgets', origin)
    expect(roots(checkout.dir)).toEqual([join(sb.root, 'srv')])
  })

  // POSIX modes; Windows does not say who can write.
  test.skipIf(process.platform === 'win32')(
    'outside the home directory, a holder or root others can write to gives none, sticky or not',
    () => {
      const checkout = sb.checkout('../tmp/proj', origin)
      const tmp = join(sb.root, 'tmp')
      expect(roots(checkout.dir)).toEqual([tmp])
      chmodSync(tmp, 0o1777)
      expect(roots(checkout.dir)).toEqual([])
      chmodSync(tmp, 0o777)
      expect(roots(checkout.dir)).toEqual([])

      // The root one up, when the holder is named after the owner.
      const owned = sb.checkout('../srv/acme/widgets', origin)
      chmodSync(join(sb.root, 'srv'), 0o1777)
      expect(roots(owned.dir)).toEqual([])
      chmodSync(join(sb.root, 'srv'), 0o755)
      expect(roots(owned.dir)).toEqual([join(sb.root, 'srv')])
    },
  )

  test.skipIf(process.platform === 'win32')(
    'inside the home directory the mode is not read',
    () => {
      const checkout = sb.checkout('dev/repos/widgets', origin)
      chmodSync(join(sb.home, 'dev', 'repos'), 0o777)
      expect(roots(checkout.dir)).toEqual([join(sb.home, 'dev', 'repos')])
      chmodSync(join(sb.home, 'dev', 'repos'), 0o755)
    },
  )

  test('an inherited GIT_DIR naming another repository does not change the answer', () => {
    // A hook in a linked worktree of another repository exports an absolute GIT_DIR.
    const other = sb.checkout('../elsewhere/acme/other', origin)
    other.commit('first')
    other.git.worktreeAdd(join(sb.root, 'wt', 'other-feature'), { branch: 'feature' })
    const checkout = sb.checkout('dev/acme/widgets', origin)
    vi.stubEnv('GIT_DIR', join(other.dir, '.git', 'worktrees', 'other-feature'))
    vi.stubEnv('GIT_WORK_TREE', join(sb.root, 'wt', 'other-feature'))
    vi.stubEnv('GIT_COMMON_DIR', join(other.dir, '.git'))
    expect(roots(checkout.dir)).toEqual([join(sb.home, 'dev')])
  })

  test("GIT_DIR='.', as a receive hook sets it, does not change the answer", () => {
    const checkout = sb.checkout('dev/acme/widgets', origin)
    vi.stubEnv('GIT_DIR', '.')
    expect(roots(checkout.dir)).toEqual([join(sb.home, 'dev')])
  })

  test('no caller, or a caller outside any checkout, gives none', () => {
    expect(roots(undefined)).toEqual([])
    expect(roots(dir(join(sb.home, 'scratch')))).toEqual([])
    expect(roots(join(sb.home, 'missing'))).toEqual([])
  })

  test('git runs through the runner given', () => {
    const checkout = sb.checkout('dev/acme/widgets', origin)
    const calls: string[][] = []
    const runner: CommandRunner = {
      run(args, opts) {
        calls.push([...args])
        return realRunner.run(args, opts)
      },
    }
    expect(defaultRoots({ ...sb.opts, caller: checkout.dir, runner })).toEqual([
      join(sb.home, 'dev'),
    ])
    expect(calls.length).toBeGreaterThan(0)
  })
})

const realRunner = spawnRunner('git', { absolutePathOnly: true })

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

describe('defaultRoots, with a home directory reached through a symlink', () => {
  const origin = 'git@github.com:acme/widgets.git'
  // <elsewhere>/link -> <root>, so <elsewhere>/link/home is the sandbox home
  // by a path that shares no prefix with the one git reports, as macOS's
  // /var/folders/... is /private/var/folders/... to git.
  const elsewhere: string[] = []
  afterEach(() => {
    for (const dir of elsewhere.splice(0)) rmSync(dir, { recursive: true, force: true })
  })
  const linkedHome = () => {
    const dir = mkdtempSync(join(tmpdir(), 'ecosystem-link-'))
    elsewhere.push(dir)
    symlinkSync(sb.root, join(dir, 'link'))
    return join(dir, 'link', 'home')
  }

  test('a checkout directly in the home directory keeps the home directory', () => {
    const home = linkedHome()
    const checkout = sb.checkout('widgets', origin)
    expect(defaultRoots({ ...sb.opts, home, caller: checkout.dir })).toEqual([sb.home])
  })

  test('a checkout that is the home directory gives none', () => {
    const home = linkedHome()
    sb.checkout('', origin)
    expect(defaultRoots({ ...sb.opts, home, caller: sb.home })).toEqual([])
  })

  test('an owner directory directly in the home directory does not step up to it', () => {
    const home = linkedHome()
    const checkout = sb.checkout('acme/widgets', origin)
    expect(defaultRoots({ ...sb.opts, home, caller: checkout.dir })).toEqual([
      join(sb.home, 'acme'),
    ])
  })

  test('a home that does not exist, under a symlink, still stops the climb', () => {
    // The home is <root>/gone, reached by the link; a checkout at
    // <root>/acme/widgets has its holder named after the owner, and the step
    // up would reach <root>, which holds the home.
    const home = join(linkedHome(), '..', 'gone')
    const checkout = sb.checkout('../acme/widgets', origin)
    expect(defaultRoots({ ...sb.opts, home, caller: checkout.dir })).toEqual([
      join(sb.root, 'acme'),
    ])
    // A checkout beside the missing home: its holder holds the home.
    const beside = sb.checkout('../widgets', origin)
    expect(defaultRoots({ ...sb.opts, home, caller: beside.dir })).toEqual([])
  })
})
