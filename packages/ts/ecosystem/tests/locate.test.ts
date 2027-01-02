/**
 * CheckoutLocator and locateCheckout, over real git checkouts in a temporary
 * home and a fake SSH alias resolver.
 */

import { existsSync, mkdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { Git, sshAliasResolver } from '@osdlc/typed-git'
import { makeGitFixture } from '@osdlc/typed-git/testing'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

import { CheckoutLocator, locateCheckout, parseRepoTarget } from '../src/repositories.ts'
import { makeSandbox, type Sandbox } from './helpers.ts'

let sb: Sandbox
beforeEach(() => {
  sb = makeSandbox()
  mkdirSync(join(sb.home, 'dev'))
  mkdirSync(join(sb.home, 'work'))
  sb.writeFile('roots:\n  - ~/dev\n  - ~/work\n')
})
afterEach(() => sb.cleanup())

/**
 * A repository kept as a bare store at `rel` under the home directory: the
 * repository in `<rel>/<store>` (`.bare` by default), cloned from a local
 * seed, with `origin` set to `url`; for `.bare`, `<rel>/.git` a file pointing
 * at it unless `gitFile` is false; and a worktree at `<rel>/<name>` for each
 * name, on a branch of that name. Returns the store's folder and a client
 * bound to the repository.
 */
function bareStore(
  rel: string,
  url: string,
  names: string[],
  opts: { store?: '.bare' | '.git'; gitFile?: boolean } = {},
): { dir: string; store: Git } {
  const name = opts.store ?? '.bare'
  // Under seed/, whatever `rel` climbs out of the home directory.
  const seed = makeGitFixture({
    dir: join(sb.root, 'seed', ...rel.split('/').filter((p) => p !== '..')),
  })
  seed.commit('first')
  const dir = join(sb.home, rel)
  mkdirSync(dir, { recursive: true })
  new Git(dir).clone(seed.dir, name, { bare: true, quiet: true })
  if (name === '.bare' && opts.gitFile !== false) {
    writeFileSync(join(dir, '.git'), 'gitdir: ./.bare\n')
  }
  const store = new Git(join(dir, name))
  store.configSet('remote.origin.url', url)
  // `main` is the seed's branch, already in the store.
  for (const branch of names) {
    store.worktreeAdd(join(dir, branch), branch === 'main' ? {} : { branch })
  }
  return { dir, store }
}

describe('locateCheckout', () => {
  test('finds a checkout by its origin, in any letter case', () => {
    const widgets = sb.checkout('dev/acme/widgets', 'https://github.com/acme/widgets.git')
    sb.checkout('dev/acme/gadgets', 'https://github.com/acme/gadgets.git')
    const expected = [
      { path: widgets.dir, origin: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
    ]
    expect(locateCheckout('acme/widgets', sb.opts)).toEqual(expected)
    expect(locateCheckout('ACME/Widgets', sb.opts)).toEqual(expected)
    expect(locateCheckout({ owner: 'acme', repo: 'widgets' }, sb.opts)).toEqual(expected)
  })

  test('returns every match, across roots, sorted by path', () => {
    const one = sb.checkout('dev/acme/widgets', 'git@github.com:acme/widgets.git')
    const two = sb.checkout('work/widgets-copy', 'https://github.com/acme/widgets')
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([one.dir, two.dir])
  })

  test('a host in the target must match the host of the origin', () => {
    const gh = sb.checkout('dev/gh/widgets', 'git@github.com:acme/widgets.git')
    const forge = sb.checkout('dev/forge/widgets', 'https://git.example.com/acme/widgets.git')
    const paths = (target: string) => locateCheckout(target, sb.opts).map((c) => c.path)
    expect(paths('github.com/acme/widgets')).toEqual([gh.dir])
    expect(paths('git.example.com/acme/widgets')).toEqual([forge.dir])
    expect(paths('acme/widgets')).toEqual([forge.dir, gh.dir])
  })

  test('an origin through an SSH alias matches the host the alias stands for', () => {
    const work = sb.checkout('dev/acme/widgets', 'git@github-work:acme/widgets.git')
    const resolveAlias = vi.fn(sb.opts.resolveAlias!)
    const found = locateCheckout('github.com/acme/widgets', { ...sb.opts, resolveAlias })
    expect(found).toEqual([
      { path: work.dir, origin: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
    ])
    expect(resolveAlias).toHaveBeenCalledWith('github-work')
  })

  /** A fake ssh that answers `-G` from `aliases`, as `~/.ssh/config` might, and records each run. */
  function recordingSsh(aliases: Record<string, string>) {
    const calls: string[][] = []
    const runner: CommandRunner = {
      run(argv) {
        calls.push(argv)
        const alias = argv.at(-1)!
        const host = aliases[alias]
        return host === undefined
          ? { exitCode: 0, stdout: `hostname ${alias}\n`, stderr: '' }
          : { exitCode: 0, stdout: `hostname ${host}\n`, stderr: '' }
      },
    }
    return { calls, resolveAlias: sshAliasResolver(runner) }
  }

  test('an alias is resolved through ssh only for a checkout whose owner and name match', () => {
    const work = sb.checkout('dev/acme/widgets', 'git@github-work:acme/widgets.git')
    sb.checkout('dev/acme/gadgets', 'git@forge-other:acme/gadgets.git')
    sb.checkout('dev/other/widgets', 'git@forge-third:other/widgets.git')
    const ssh = recordingSsh({ 'github-work': 'ssh.github.com' })
    const found = locateCheckout('github.com/acme/widgets', {
      ...sb.opts,
      resolveAlias: ssh.resolveAlias,
    })
    expect(found).toEqual([
      { path: work.dir, origin: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
    ])
    expect(ssh.calls).toEqual([['-G', '--', 'github-work']])
  })

  test('a nested group behind an alias is still found by its whole owner', () => {
    const work = sb.checkout('dev/group/repo', 'git@gitlab-work:group/sub/repo.git')
    const ssh = recordingSsh({ 'gitlab-work': 'gitlab.com' })
    const opts = { ...sb.opts, resolveAlias: ssh.resolveAlias }
    expect(locateCheckout({ host: 'gitlab.com', owner: 'group/sub', repo: 'repo' }, opts)).toEqual([
      { path: work.dir, origin: { host: 'gitlab.com', owner: 'group/sub', repo: 'repo' } },
    ])
  })

  test("a checkout's origin host that is not a plain host name never reaches ssh", () => {
    const planted = sb.checkout('dev/acme/widgets', 'git@x$(touch pwned)y:acme/widgets.git')
    const ssh = recordingSsh({})
    const found = locateCheckout('acme/widgets', { ...sb.opts, resolveAlias: ssh.resolveAlias })
    expect(found.map((c) => c.path)).toEqual([planted.dir])
    expect(ssh.calls).toEqual([])
  })

  test('a linked worktree under a root counts once, as its main checkout', () => {
    const main = sb.checkout('dev/acme/widgets', 'git@github.com:acme/widgets.git')
    main.commit('first')
    main.git.worktreeAdd(join(sb.home, 'work', 'widgets-feature'), { branch: 'feature' })
    main.git.worktreeAdd(join(sb.home, 'work', 'widgets-fix'), { branch: 'fix' })
    expect(locateCheckout('acme/widgets', sb.opts)).toEqual([
      { path: main.dir, origin: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
    ])
  })

  test('a worktree under a root whose main checkout is elsewhere gives the main checkout', () => {
    const main = sb.checkout('../elsewhere/widgets', 'git@github.com:acme/widgets.git')
    main.commit('first')
    main.git.worktreeAdd(join(sb.home, 'dev', 'widgets-feature'), { branch: 'feature' })
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([main.dir])
  })

  test('a checkout without origin, or with an origin that names no repository, is skipped', () => {
    sb.checkout('dev/no-origin')
    sb.checkout('dev/local-origin', join(sb.root, 'some', 'path'))
    const locator = new CheckoutLocator(sb.opts)
    expect(locator.checkouts()).toEqual([])
  })

  test('a directory with a .git that git cannot read is skipped', () => {
    mkdirSync(join(sb.home, 'dev', 'broken'))
    writeFileSync(join(sb.home, 'dev', 'broken', '.git'), 'gitdir: /nowhere\n')
    const good = sb.checkout('dev/widgets', 'git@github.com:acme/widgets.git')
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([good.dir])
  })

  test('a broken .git under a root does not answer with the repository around the root', () => {
    // ~/outer is a repository, and the only root sits inside it.
    sb.checkout('outer', 'git@github.com:acme/outer.git')
    mkdirSync(join(sb.home, 'outer', 'sub', 'broken', '.git'), { recursive: true })
    const real = sb.checkout('outer/sub/widgets', 'git@github.com:acme/widgets.git')
    real.commit('first')
    real.git.worktreeAdd(join(sb.home, 'outer', 'sub', 'widgets-feature'), { branch: 'feature' })
    sb.writeFile('roots:\n  - ~/outer/sub\n')
    expect(new CheckoutLocator(sb.opts).checkouts()).toEqual([
      { path: real.dir, origin: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
    ])
  })

  test('a dotfiles repository at the home directory is never the answer', () => {
    sb.checkout('', 'git@github.com:me/dotfiles.git')
    mkdirSync(join(sb.home, 'dev', 'half-made', '.git'), { recursive: true })
    expect(locateCheckout('me/dotfiles', sb.opts)).toEqual([])
  })

  test('a symlink under a root to a broken .git elsewhere does not answer with the home repository', () => {
    sb.checkout('', 'git@github.com:me/dotfiles.git')
    mkdirSync(join(sb.home, 'stash', 'half', '.git'), { recursive: true })
    symlinkSync(join(sb.home, 'stash', 'half'), join(sb.home, 'dev', 'link'))
    expect(new CheckoutLocator(sb.opts).checkouts()).toEqual([])
  })

  test('a symlink under a root to a real checkout resolves to the checkout', () => {
    const real = sb.checkout('../elsewhere/widgets', 'git@github.com:acme/widgets.git')
    symlinkSync(real.dir, join(sb.home, 'dev', 'widgets'))
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([real.dir])
  })

  test.skipIf(process.platform === 'win32')(
    'a parent path holding the path delimiter does not defeat the stop',
    () => {
      // `a:b` cannot be written in GIT_CEILING_DIRECTORIES, so git searches upward.
      sb.checkout('', 'git@github.com:me/dotfiles.git')
      mkdirSync(join(sb.home, 'a:b', 'broken', '.git'), { recursive: true })
      const real = sb.checkout('a:b/widgets', 'git@github.com:acme/widgets.git')
      sb.writeFile('roots:\n  - ~/a:b\n')
      expect(new CheckoutLocator(sb.opts).checkouts()).toEqual([
        { path: real.dir, origin: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
      ])
    },
  )

  test('a root spelled in another letter case finds the checkouts under it', (ctx) => {
    // Only a case-insensitive disk, such as macOS's default, can spell a root two ways.
    if (!existsSync(join(sb.home, 'DEV'))) ctx.skip()
    const real = sb.checkout('dev/widgets', 'git@github.com:acme/widgets.git')
    real.commit('first')
    real.git.worktreeAdd(join(sb.home, 'work', 'widgets-feature'), { branch: 'feature' })
    sb.writeFile('roots:\n  - ~/DEV\n  - ~/Work\n')
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([real.dir])
    // A symlink to the checkout, spelled in another case.
    symlinkSync(join(sb.home, 'DEV', 'WIDGETS'), join(sb.home, 'work', 'link'))
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([real.dir])
  })

  test.skipIf(process.platform === 'win32')('a directory name ending in a space is found', () => {
    const real = sb.checkout('dev/widgets ', 'git@github.com:acme/widgets.git')
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([real.dir])
  })

  test('an inherited GIT_DIR does not make every directory answer as its repository', () => {
    const hook = sb.checkout('../hook-repo', 'git@github.com:acme/hooked.git')
    const real = sb.checkout('dev/widgets', 'git@github.com:acme/widgets.git')
    mkdirSync(join(sb.home, 'dev', 'broken', '.git'), { recursive: true })
    // What a git hook running in hook-repo exports.
    vi.stubEnv('GIT_DIR', join(hook.dir, '.git'))
    vi.stubEnv('GIT_WORK_TREE', hook.dir)
    vi.stubEnv('GIT_CEILING_DIRECTORIES', '')
    expect(new CheckoutLocator(sb.opts).checkouts()).toEqual([
      { path: real.dir, origin: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
    ])
  })

  test('a directory whose .git is a bare repository with no worktrees is not a checkout', () => {
    const bare = makeGitFixture({ dir: join(sb.home, 'dev', 'store', '.git'), bare: true })
    bare.git.remoteAdd('origin', 'git@github.com:acme/widgets.git')
    expect(new CheckoutLocator(sb.opts).checkouts()).toEqual([])
  })

  test('a bare store with its worktrees beside it counts once, as the worktree on its HEAD branch', () => {
    const plain = sb.checkout('dev/gadgets', 'git@github.com:acme/gadgets.git')
    // feature-x sorts before main; main is the store's HEAD.
    const { dir, store } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', [
      'main',
      'feature-x',
    ])
    // A worktree of it under another root resolves to the same row.
    store.worktreeAdd(join(sb.home, 'work', 'widgets-fix'), { branch: 'fix' })
    expect(new CheckoutLocator(sb.opts).checkouts()).toEqual([
      { path: plain.dir, origin: { host: 'github.com', owner: 'acme', repo: 'gadgets' } },
      {
        path: join(dir, 'main'),
        origin: { host: 'github.com', owner: 'acme', repo: 'widgets' },
      },
    ])
  })

  test('a bare store with no .git file is found through its worktrees, once', () => {
    const { dir } = bareStore(
      'dev/widgets',
      'git@github.com:acme/widgets.git',
      ['main', 'feature-x'],
      { gitFile: false },
    )
    expect(locateCheckout('acme/widgets', sb.opts)).toEqual([
      {
        path: join(dir, 'main'),
        origin: { host: 'github.com', owner: 'acme', repo: 'widgets' },
      },
    ])
  })

  test('a worktree path reused by another clone does not stand for the store', () => {
    const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', ['main'])
    // Remove the worktree without pruning, then clone another repository at its path.
    rmSync(join(dir, 'main'), { recursive: true, force: true })
    const seed = makeGitFixture({ dir: join(sb.root, 'seed', 'other') })
    seed.commit('first')
    new Git(dir).clone(seed.dir, 'main', { quiet: true })
    new Git(join(dir, 'main')).configSet('remote.origin.url', 'git@github.com:acme/gadgets.git')
    expect(locateCheckout('acme/widgets', sb.opts)).toEqual([])
  })

  test('a bare repository as the .git folder is found through its worktrees', () => {
    const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', ['main'], {
      store: '.git',
    })
    expect(locateCheckout('acme/widgets', sb.opts)).toEqual([
      { path: join(dir, 'main'), origin: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
    ])
  })

  test.each([
    { store: '.git', rel: 'dev/widgets', where: 'under a root' },
    { store: '.bare', rel: 'dev/widgets', where: 'under a root' },
    { store: '.git', rel: '../elsewhere/widgets', where: 'outside the roots' },
    { store: '.bare', rel: '../elsewhere/widgets', where: 'outside the roots' },
  ] as const)(
    'a bare $store store $where, with its only worktree under another root, is that worktree, once',
    ({ store, rel }) => {
      const { store: git } = bareStore(rel, 'git@github.com:acme/widgets.git', [], { store })
      const worktree = join(sb.home, 'work', 'widgets-main')
      git.worktreeAdd(worktree, { startPoint: 'main' })
      expect(new CheckoutLocator(sb.opts).checkouts()).toEqual([
        { path: worktree, origin: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
      ])
    },
  )

  test('a bare store with no worktree on its HEAD branch counts as its first worktree by path', () => {
    const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', [
      'zeta',
      'feature-x',
    ])
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([
      join(dir, 'feature-x'),
    ])
  })

  test('a bare store passes over a worktree whose folder is gone', () => {
    const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', [
      'main',
      'feature-x',
    ])
    // The worktree on the HEAD branch is gone, so the first by path stands in.
    rmSync(join(dir, 'main'), { recursive: true, force: true })
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([
      join(dir, 'feature-x'),
    ])
  })

  test('a worktree of a bare store moved without git stands for it when git lists no other', () => {
    const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', ['main'])
    // git still lists it at dev/widgets/main; the walk meets the store first, then the worktree.
    const moved = join(sb.home, 'work', 'widgets-main')
    renameSync(join(dir, 'main'), moved)
    expect(new CheckoutLocator(sb.opts).checkouts()).toEqual([
      { path: moved, origin: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
    ])
  })

  test.each([
    ['.bare', 'trunk'],
    ['.git', 'trunk'],
    ['.bare', '.trunk'],
  ] as const)(
    'a worktree renamed in the folder of its bare store %s to %s stands for it when git lists no other',
    (store, name) => {
      const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', ['main'], {
        store,
      })
      renameSync(join(dir, 'main'), join(dir, name))
      expect(new CheckoutLocator(sb.opts).checkouts()).toEqual([
        {
          path: join(dir, name),
          origin: { host: 'github.com', owner: 'acme', repo: 'widgets' },
        },
      ])
    },
  )

  test('a worktree git lists stands for a bare store before one renamed in its folder', () => {
    const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', [
      'main',
      'feature-x',
    ])
    renameSync(join(dir, 'main'), join(dir, 'a-main'))
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([
      join(dir, 'feature-x'),
    ])
  })

  test('of the worktrees renamed in the folder of a bare store, the first by path stands', () => {
    const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', [
      'main',
      'feature-x',
    ])
    // Neither is a worktree of the store: another repository, and a link that leads nowhere.
    makeGitFixture({ dir: join(dir, 'a-other') }).git.remoteAdd(
      'origin',
      'git@github.com:acme/other.git',
    )
    symlinkSync('a-loop', join(dir, 'a-loop'), 'dir')
    mkdirSync(join(dir, 'fix'))
    renameSync(join(dir, 'main'), join(dir, 'trunk'))
    renameSync(join(dir, 'feature-x'), join(dir, 'fix', 'x'))
    expect(new CheckoutLocator(sb.opts).checkouts().map((c) => c.path)).toEqual([
      join(dir, 'fix', 'x'),
    ])
  })

  test('maxDepth limits how deep a store folder is looked in for a renamed worktree', () => {
    const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', ['main'])
    mkdirSync(join(dir, 'a', 'b'), { recursive: true })
    renameSync(join(dir, 'main'), join(dir, 'a', 'b', 'trunk'))
    const shallow = new CheckoutLocator({ ...sb.opts, maxDepth: 2 })
    expect(shallow.locate('acme/widgets')).toEqual([])
    // Not counted: a store whose worktrees were deleted would raise it on every scan.
    expect(shallow.depthLimited).toBe(0)
    // Three levels below the store's folder, which itself sits one below the root.
    expect(locateCheckout('acme/widgets', { ...sb.opts, maxDepth: 3 })).toHaveLength(1)
  })

  test('the folder of a bare store with no worktree at all is not looked in', () => {
    const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', [])
    // Not a worktree of the store: git is asked about it only when the folder is walked.
    makeGitFixture({ dir: join(dir, 'other') })
    const asked: (string | undefined)[] = []
    const runner: CommandRunner = {
      run(args, opts) {
        asked.push(opts?.cwd)
        return spawnRunner('git', { absolutePathOnly: true }).run(args, opts)
      },
    }
    expect(new CheckoutLocator({ ...sb.opts, runner }).checkouts()).toEqual([])
    expect(asked).toContain(dir)
    expect(asked).not.toContain(join(dir, 'other'))
  })

  test('maxDepth 0 on a root that is a store folder looks at nothing below it', () => {
    const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', ['main'])
    renameSync(join(dir, 'main'), join(dir, 'trunk'))
    sb.writeFile('roots:\n  - ~/dev/widgets\n')
    expect(locateCheckout('acme/widgets', { ...sb.opts, maxDepth: 0 })).toEqual([])
    expect(locateCheckout('acme/widgets', { ...sb.opts, maxDepth: 1 })).toHaveLength(1)
  })

  test('a worktree git lists stands for a bare store before one moved without git', () => {
    const { dir } = bareStore(
      '../elsewhere/widgets',
      'git@github.com:acme/widgets.git',
      ['main', 'feature-x'],
      { gitFile: false },
    )
    renameSync(join(dir, 'main'), join(sb.home, 'work', 'widgets-main'))
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([
      join(sb.root, 'elsewhere', 'widgets', 'feature-x'),
    ])
  })

  test('safe.bareRepository=explicit does not hide the HEAD branch of a bare store', () => {
    const { dir } = bareStore('dev/widgets', 'git@github.com:acme/widgets.git', [
      'main',
      'feature-x',
    ])
    writeFileSync(join(sb.root, 'gitconfig'), '[safe]\n\tbareRepository = explicit\n')
    expect(locateCheckout('acme/widgets', sb.opts).map((c) => c.path)).toEqual([join(dir, 'main')])
  })

  test('a root that is itself a checkout gives that checkout alone', () => {
    const home = sb.checkout('', 'git@github.com:me/dotfiles.git')
    sb.checkout('dev/widgets', 'git@github.com:acme/widgets.git')
    sb.writeFile("roots:\n  - '~'\n")
    expect(new CheckoutLocator(sb.opts).checkouts().map((c) => c.path)).toEqual([home.dir])
  })

  test('a .git file pointing at a missing or empty bare store is skipped', () => {
    sb.checkout('', 'git@github.com:me/dotfiles.git')
    for (const name of ['missing', 'empty']) {
      mkdirSync(join(sb.home, 'dev', name))
      writeFileSync(join(sb.home, 'dev', name, '.git'), 'gitdir: ./.bare\n')
    }
    mkdirSync(join(sb.home, 'dev', 'empty', '.bare'))
    const good = sb.checkout('dev/widgets', 'git@github.com:acme/widgets.git')
    expect(new CheckoutLocator(sb.opts).checkouts()).toEqual([
      { path: good.dir, origin: { host: 'github.com', owner: 'acme', repo: 'widgets' } },
    ])
  })

  test('maxDepth limits how deep a bare store is looked for', () => {
    bareStore('dev/a/b/c/widgets', 'git@github.com:acme/widgets.git', ['main'])
    expect(locateCheckout('acme/widgets', sb.opts)).toEqual([])
    expect(locateCheckout('acme/widgets', { ...sb.opts, maxDepth: 4 })).toHaveLength(1)
  })

  test('no match is []', () => {
    sb.checkout('dev/acme/widgets', 'git@github.com:acme/widgets.git')
    expect(locateCheckout('acme/other', sb.opts)).toEqual([])
  })

  test('maxDepth limits how deep a root is walked', () => {
    sb.checkout('dev/a/b/c/widgets', 'git@github.com:acme/widgets.git')
    expect(locateCheckout('acme/widgets', sb.opts)).toEqual([])
    expect(locateCheckout('acme/widgets', { ...sb.opts, maxDepth: 4 })).toHaveLength(1)
  })

  test('depthLimited counts the directories maxDepth left unopened, over every root', () => {
    sb.checkout('dev/a/b/c/widgets', 'git@github.com:acme/widgets.git')
    sb.checkout('work/x/y/z/gadgets', 'git@github.com:acme/gadgets.git')
    const shallow = new CheckoutLocator(sb.opts)
    expect(shallow.locate('acme/widgets')).toEqual([])
    expect(shallow.depthLimited).toBe(2)
    // Read before any locate, it scans.
    expect(new CheckoutLocator({ ...sb.opts, maxDepth: 4 }).depthLimited).toBe(0)
  })

  test('with no file, the default roots of the caller are scanned', () => {
    sb.writeFile('')
    const caller = sb.checkout('dev/acme/app', 'git@github.com:acme/app.git')
    const widgets = sb.checkout('dev/acme/widgets', 'git@github.com:acme/widgets.git')
    sb.checkout('work/widgets', 'git@github.com:acme/widgets.git')
    const found = locateCheckout('acme/widgets', { ...sb.opts, caller: caller.dir })
    expect(found.map((c) => c.path)).toEqual([widgets.dir])
  })
})

describe('CheckoutLocator', () => {
  test('gives the roots searched and the file before any scan', () => {
    const locator = new CheckoutLocator(sb.opts)
    expect(locator.roots).toEqual([join(sb.home, 'dev'), join(sb.home, 'work')])
    expect(locator.source).toBe('file')
    expect(locator.file).toBe(sb.file)
  })

  test('builds one index: many targets, one scan', () => {
    sb.checkout('dev/acme/widgets', 'git@github.com:acme/widgets.git')
    sb.checkout('dev/acme/gadgets', 'git@github.com:acme/gadgets.git')
    // The resolver is asked once, the first time a locate matches this checkout by owner and name.
    sb.checkout('dev/forge/tool', 'git@forge:acme/tool.git')
    const calls: string[] = []
    const resolveAlias = (alias: string) => {
      calls.push(alias)
      return null
    }
    const locator = new CheckoutLocator({ ...sb.opts, resolveAlias })
    expect(locator.locate('acme/widgets')).toHaveLength(1)
    expect(locator.locate('acme/gadgets')).toHaveLength(1)
    expect(locator.locate('acme/tool')).toHaveLength(1)
    expect(calls).toEqual(['forge'])

    // A checkout made after the scan is not in this locator's index; a new locator sees it.
    sb.checkout('work/late', 'git@github.com:acme/late.git')
    expect(locator.locate('acme/late')).toEqual([])
    expect(new CheckoutLocator(sb.opts).locate('acme/late')).toHaveLength(1)
  })

  test('warnings go to onWarn', () => {
    sb.writeFile('roots:\n  - dev\n')
    const onWarn = vi.fn()
    expect(new CheckoutLocator({ ...sb.opts, onWarn }).roots).toEqual([])
    expect(onWarn).toHaveBeenCalledWith(`${sb.file}: root 'dev' is not an absolute path; ignored`)
  })
})

describe('parseRepoTarget', () => {
  test('owner/name carries no host; host/owner/name does', () => {
    expect(parseRepoTarget('acme/widgets')).toEqual({ owner: 'acme', repo: 'widgets' })
    expect(parseRepoTarget(' github.com/acme/widgets ')).toEqual({
      host: 'github.com',
      owner: 'acme',
      repo: 'widgets',
    })
  })

  test('any other shape throws', () => {
    for (const bad of ['widgets', 'a/b/c/d', 'acme/', '/widgets', '']) {
      expect(() => parseRepoTarget(bad)).toThrow(/is not owner\/name or host\/owner\/name/)
    }
  })
})
