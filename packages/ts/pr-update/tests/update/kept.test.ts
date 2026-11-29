import { afterEach, beforeEach, describe, expect, test } from 'vitest'
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { Git } from '@osdlc/typed-git'

import {
  keptBranch,
  keptOwnerElsewhere,
  keptPushBranch,
  type KeptPlace,
  type KeptRecord,
} from '../../src/update/kept.ts'

describe('kept branch names', () => {
  const git = new Git(tmpdir())
  const validBranch = (name: string): boolean =>
    git.raw(['check-ref-format', '--branch', name]).exitCode === 0

  test('an ordinary repository keeps its name', () => {
    expect(keptBranch('acme/api', 7)).toBe('pr-update/failed-acme-api-7')
    expect(keptPushBranch('acme/my.api', 7)).toBe('kept/acme-my.api-7')
    expect(keptPushBranch('group/sub/api', 7)).toBe('kept/group-sub_api-7')
  })

  test.each(['acme/a..b', 'acme/a...b', '.acme/api', 'acme/a@{b'])(
    'the names for %s are branch names git takes',
    (repo) => {
      expect(validBranch(keptBranch(repo, 7))).toBe(true)
      expect(validBranch(keptPushBranch(repo, 7))).toBe(true)
    },
  )
})

describe('keptOwnerElsewhere', () => {
  let root: string
  let gitDir: string
  let place: KeptPlace
  const record = (owner: string): KeptRecord => ({
    repo: 'acme/api',
    number: 7,
    head: 'topic',
    base: 'main',
    headOid: null,
    baseOid: null,
    path: join(root, 'kept', '7'),
    branch: 'pr-update/failed-acme-api-7',
    gitDir: owner,
  })

  beforeEach(() => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'pr-update-kept-')))
    gitDir = join(root, 'api.git')
    mkdirSync(gitDir)
    place = { dir: join(root, 'kept'), trees: join(root, 'worktrees'), gitDir }
  })
  afterEach(() => rmSync(root, { recursive: true, force: true }))

  test('the git directory serving the run is not elsewhere', () => {
    expect(keptOwnerElsewhere(place, record(gitDir))).toBeNull()
  })

  // A record an older run wrote names the directory as that run spelled it: through a symlink
  // here, as a Windows short name or another letter case on macOS would be.
  test('nor is the same directory under another spelling', () => {
    const link = join(root, 'link.git')
    // A junction on Windows, which needs no privilege; the type is ignored elsewhere.
    symlinkSync(gitDir, link, 'junction')
    expect(keptOwnerElsewhere(place, record(link))).toBeNull()
  })

  test('another git directory that exists is elsewhere; one that is gone is not', () => {
    const other = join(root, 'other.git')
    mkdirSync(other)
    expect(keptOwnerElsewhere(place, record(other))).toBe(other)
    expect(keptOwnerElsewhere(place, record(join(root, 'gone.git')))).toBeNull()
  })

  // Windows has no search bit for chmod to take away, and root searches any folder.
  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
    'one that cannot be read is not gone, so it is elsewhere (final review round 3)',
    () => {
      const shut = join(root, 'shut')
      const other = join(shut, 'other.git')
      mkdirSync(other, { recursive: true })
      chmodSync(shut, 0o000)
      try {
        expect(keptOwnerElsewhere(place, record(other))).toBe(other)
      } finally {
        chmodSync(shut, 0o700)
      }
      rmSync(shut, { recursive: true })
      expect(keptOwnerElsewhere(place, record(other))).toBeNull()
    },
  )
})
