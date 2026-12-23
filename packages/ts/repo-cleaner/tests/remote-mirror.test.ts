/** Mirror names and messages never carry a URL's credentials; a clone race ends in one mirror. */

import { describe, expect, test } from 'vitest'
import { mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'

import { spawnRunner, type CommandRunner } from '@osdlc/command-seam'
import { makeBareAndWorker } from '@osdlc/typed-git/testing'

import { cannedGh, sh } from './helpers.ts'
import { renderText } from '../src/render.ts'
import { nameFromUrl, networkRemoteKey, repositoryAddress } from '../src/repository.ts'
import { sweep } from '../src/sweep.ts'
import { ensureMirror, mirrorName, mirrorProblem } from '../src/remote-mirror.ts'
import { errorText, redactUrl } from '../src/util.ts'

describe('redactUrl', () => {
  test('drops user-info, query and fragment, and leaves other text alone', () => {
    expect(redactUrl('https://me:TOKEN@host.example/acme/repo.git')).toBe(
      'https://host.example/acme/repo.git',
    )
    expect(redactUrl('fatal: https://x:TOKEN@h/a/b.git?t=SECRET#f not found')).toBe(
      'fatal: https://h/a/b.git not found',
    )
    expect(redactUrl('git@github.com:acme/repo.git')).toBe('git@github.com:acme/repo.git')
  })

  test('a password that holds an unescaped `@` is dropped whole', () => {
    expect(redactUrl('https://me:to@ken@host.example/acme/repo.git')).toBe(
      'https://host.example/acme/repo.git',
    )
    expect(redactUrl('https://host.example/acme/repo.git?mail=a@b')).toBe(
      'https://host.example/acme/repo.git',
    )
    for (const c of ['?', '#']) {
      expect(redactUrl(`https://me:to${c}ken@host.example/acme/repo.git`)).toBe(
        'https://host.example/acme/repo.git',
      )
    }
  })

  test('a password that holds an unescaped `/` is dropped whole', () => {
    for (const secret of ['se/cret', 'se?cr/et', '12a/b#c']) {
      expect(redactUrl(`fatal: 'https://me:${secret}@host.example/acme/repo.git' failed`)).toBe(
        "fatal: 'https://host.example/acme/repo.git' failed",
      )
    }
    // Neither a port nor a path with an `@` is a password.
    for (const url of ['https://host.example:8443/a/@scope/b', 'ssh://[::1]:22/a/@b']) {
      expect(redactUrl(url)).toBe(url)
    }
  })
})

test('a remote is named without a password git cannot read', () => {
  const key = 'host.example/acme/repo'
  for (const secret of ['to@ken', 'se/cret']) {
    const url = `https://me:${secret}@host.example/acme/repo.git`
    expect(networkRemoteKey(url)).toBe(key)
    expect(repositoryAddress(url)).toBe(key)
    expect(nameFromUrl(url, '/').host).toBe('host.example')
  }
  expect(networkRemoteKey('https://me:TOKEN@host.example:8443/acme/repo.git')).toBe(
    'host.example:8443/acme/repo',
  )
  expect(networkRemoteKey('https://host.example/acme/repo.git?token=TOKEN')).toBe(key)
  expect(networkRemoteKey('https://12?z/zk@host.example/acme/repo.git')).not.toContain('zk')
  expect(errorText(new Error('fatal: https://me:TOKEN@host.example/a/b.git\ngone'))).toBe(
    'fatal: https://host.example/a/b.git gone',
  )
  const pair = makeBareAndWorker()
  try {
    const root = pair.worker.dir
    sh(root, ['commit', '-q', '--allow-empty', '-m', 'initial'])
    sh(root, ['push', '-q', '-u', 'origin', 'main'])
    for (const secret of ['q9x@z7k', 'q9x/z7k']) {
      const url = `https://me:${secret}@127.0.0.1:1/acme/repo.git?token=q9x`
      sh(root, ['remote', 'set-url', 'origin', url])
      const gh = cannedGh([])
      const s = sweep([root], { cwd: root, remotes: [''], offline: true, provider: 'github', gh })
      expect(s.repos[0]!.repo!.provider).toMatchObject({
        host: '127.0.0.1',
        project: 'acme/repo',
      })
      const failed = sweep([root], { cwd: root, provider: 'none', remotes: [''] })
      expect(s.repos[0]!.repo!.slug).toBe('127.0.0.1/acme/repo')
      for (const text of [JSON.stringify([s, failed]), renderText(s), renderText(failed)]) {
        for (const part of ['q9x', 'z7k']) expect(text).not.toContain(part)
      }
    }
  } finally {
    pair.cleanup()
  }
})

describe('mirrorName', () => {
  test('a token in user-info or a query never reaches the name', () => {
    for (const url of [
      'https://me:TOKEN@git.example.com/acme/repo.git',
      'https://git.example.com/acme/repo.git?token=TOKEN',
      'https://git.example.com/acme/repo.git#TOKEN',
    ]) {
      const name = mirrorName(url)
      expect(name).not.toContain('TOKEN')
      expect(name).toMatch(/^git\.example\.com-acme-repo-[0-9a-f]{12}$/)
    }
  })

  test('two URLs of one repository get two mirrors', () => {
    expect(mirrorName('https://github.com/acme/repo.git')).not.toBe(
      mirrorName('git@github.com:acme/repo.git'),
    )
  })
})

describe('ensureMirror', () => {
  test('a mirror is reused when the user’s git config rewrites its URL', () => {
    const pair = makeBareAndWorker()
    const cache = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-mirror-')))
    try {
      sh(pair.worker.dir, ['commit', '-q', '--allow-empty', '-m', 'initial'])
      sh(pair.worker.dir, ['push', '-q', 'origin', 'main'])
      const url = 'https://git.example.invalid/acme/repo.git'
      const real = spawnRunner('git', { absolutePathOnly: true })
      // As in a user's ~/.gitconfig: fetches and pushes rewritten, each its own way.
      const git: CommandRunner = {
        binary: 'git',
        run: (argv, opts) =>
          real.run(argv, {
            ...opts,
            env: {
              ...opts?.env,
              GIT_CONFIG_COUNT: '2',
              GIT_CONFIG_KEY_0: `url.${pair.bare.dir}.insteadOf`,
              GIT_CONFIG_VALUE_0: url,
              GIT_CONFIG_KEY_1: 'url.ssh://git@git.example.invalid/.pushInsteadOf',
              GIT_CONFIG_VALUE_1: 'https://git.example.invalid/',
            },
          }),
      }
      const dir = ensureMirror(url, cache, { git })
      expect(mirrorProblem(dir, url, { git })).toBeNull()
      expect(ensureMirror(url, cache, { git })).toBe(dir)
      expect(mirrorProblem(dir, 'https://git.example.invalid/other.git', { git })).toContain(
        'another URL',
      )
      // A rewrite in the clone's own config is not the user's: it is refused.
      sh(dir, ['config', 'url./elsewhere.pushInsteadOf', url])
      expect(mirrorProblem(dir, url, { git })).toContain('pushes somewhere other than')
      sh(dir, ['config', '--unset', 'url./elsewhere.pushInsteadOf'])
      expect(mirrorProblem(dir, url, { git })).toBeNull()
      for (const key of ['include.path', 'includeIf.gitdir:/.path']) {
        sh(dir, ['config', key, '/elsewhere'])
        expect(mirrorProblem(dir, url, { git })).toContain('pushes somewhere other than')
        sh(dir, ['config', '--unset', key])
      }
      sh(dir, ['config', 'extensions.worktreeConfig', 'true'])
      sh(dir, ['config', '--worktree', 'url./elsewhere.pushInsteadOf', url])
      expect(mirrorProblem(dir, url, { git })).toContain('pushes somewhere other than')
    } finally {
      rmSync(cache, { recursive: true, force: true })
      pair.cleanup()
    }
  })

  test('a mirror is reused when the user’s git config names a clone’s remote', () => {
    const pair = makeBareAndWorker()
    const cache = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-mirror-')))
    try {
      sh(pair.worker.dir, ['commit', '-q', '--allow-empty', '-m', 'initial'])
      sh(pair.worker.dir, ['push', '-q', 'origin', 'main'])
      const real = spawnRunner('git', { absolutePathOnly: true })
      const git: CommandRunner = {
        binary: 'git',
        run: (argv, opts) =>
          real.run(argv, {
            ...opts,
            env: {
              ...opts?.env,
              GIT_CONFIG_COUNT: '1',
              GIT_CONFIG_KEY_0: 'clone.defaultRemoteName',
              GIT_CONFIG_VALUE_0: 'upstream',
            },
          }),
      }
      const dir = ensureMirror(pair.bare.dir, cache, { git })
      expect(ensureMirror(pair.bare.dir, cache, { git })).toBe(dir)
    } finally {
      rmSync(cache, { recursive: true, force: true })
      pair.cleanup()
    }
  })

  test('a run that loses the race to clone the same URL uses the winner clone', () => {
    const pair = makeBareAndWorker()
    try {
      sh(pair.worker.dir, ['commit', '-q', '--allow-empty', '-m', 'initial'])
      sh(pair.worker.dir, ['push', '-q', 'origin', 'main'])
      const cache = realpathSync(mkdtempSync(join(tmpdir(), 'repo-cleaner-mirror-')))
      const url = pair.bare.dir
      const winner = join(cache, mirrorName(url))
      const real = spawnRunner('git', { absolutePathOnly: true })
      // The other run's clone lands in the final directory while this one is
      // still cloning to its staging directory.
      const racing: CommandRunner = {
        binary: 'git',
        run(argv, opts) {
          if (argv.includes('clone'))
            real.run(['clone', '-q', '--no-checkout', '--', url, winner], opts)
          return real.run(argv, opts)
        },
      }
      try {
        expect(ensureMirror(url, cache, { git: racing })).toBe(winner)
        expect(readdirSync(cache)).toEqual([basename(winner)])
      } finally {
        rmSync(cache, { recursive: true, force: true })
      }
    } finally {
      pair.cleanup()
    }
  })
})
