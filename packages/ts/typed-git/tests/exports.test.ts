/**
 * Exported values that no other suite names: the scan defaults, the
 * command-seam runners the entry point re-exports, and the shape of the
 * public surface.
 */

import { describe, expect, test } from 'vitest'

import type * as Client from '../src/client.ts'
import type * as Entry from '../src/index.ts'

import { readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'

import {
  asAsync,
  CommandFailed,
  DEFAULT_MAX_DEPTH,
  DEFAULT_WARN_AFTER,
  runChecked,
  runCheckedAsync,
  spawnRunner,
  spawnRunnerAsync,
  spawnRunnerBytes,
  spawnRunnerBytesAsync,
  type AsyncBytesCommandRunner,
  type BytesCommandRunner,
  type CleanOptions,
  type CommitFlags,
  type ConfigGetOptions,
  type ConfigScope,
  type DiffCheckOptions,
  type DiffCheckResult,
  type DiffTextOptions,
  type GcOptions,
  type HashObjectOptions,
  type MktreeEntry,
  type PushOptions,
  type RemoteGetUrlOptions,
  type RemoteSetBranchesOptions,
  type RemoteSetHeadOptions,
  type StatusEntriesOptions,
  type StatusEntry,
  type UpdateRefOptions,
  type WorktreeAddOptions,
} from '../src/index.ts'
import type {
  BareAndWorker,
  MakeBareAndWorkerOptions,
  MakeOriginAndCheckoutOptions,
  OriginAndCheckout,
} from '../src/testing.ts'

const CWD = tmpdir()

describe('scan defaults', () => {
  test('DEFAULT_MAX_DEPTH is 3', () => {
    expect(DEFAULT_MAX_DEPTH).toBe(3)
  })

  test('DEFAULT_WARN_AFTER is 10_000', () => {
    expect(DEFAULT_WARN_AFTER).toBe(10_000)
  })
})

describe('re-exported runners', () => {
  test('spawnRunner runs a real binary', () => {
    const r = spawnRunner('git').run(['--version'], { cwd: CWD })
    expect(r.exitCode).toBe(0)
    expect(r.stdout.startsWith('git version')).toBe(true)
  })

  test('spawnRunnerAsync runs a real binary', async () => {
    const r = await spawnRunnerAsync('git').run(['--version'], { cwd: CWD })
    expect(r.exitCode).toBe(0)
    expect(r.stdout.startsWith('git version')).toBe(true)
  })

  test('spawnRunnerBytes and spawnRunnerBytesAsync return stdout as bytes', async () => {
    const sync: BytesCommandRunner = spawnRunnerBytes('git')
    const async: AsyncBytesCommandRunner = spawnRunnerBytesAsync('git')
    for (const r of [
      sync.run(['--version'], { cwd: CWD }),
      await async.run(['--version'], { cwd: CWD }),
    ]) {
      expect(r.exitCode).toBe(0)
      expect(Buffer.isBuffer(r.stdout)).toBe(true)
      expect(r.stdout.toString().startsWith('git version')).toBe(true)
    }
  })

  test('runChecked returns the result on exit 0 and throws CommandFailed otherwise', () => {
    const ok = { run: () => ({ exitCode: 0, stdout: 'out', stderr: '' }) }
    const bad = { run: () => ({ exitCode: 2, stdout: '', stderr: 'boom' }) }
    expect(runChecked(ok, ['x'], { cwd: CWD }).stdout).toBe('out')
    expect(() => runChecked(bad, ['x'], { cwd: CWD })).toThrow(CommandFailed)
  })

  test('runCheckedAsync resolves on exit 0 and rejects with CommandFailed otherwise', async () => {
    const ok = { run: async () => ({ exitCode: 0, stdout: 'out', stderr: '' }) }
    const bad = { run: async () => ({ exitCode: 2, stdout: '', stderr: 'boom' }) }
    expect((await runCheckedAsync(ok, ['x'], { cwd: CWD })).stdout).toBe('out')
    await expect(runCheckedAsync(bad, ['x'], { cwd: CWD })).rejects.toBeInstanceOf(CommandFailed)
  })

  test('asAsync gives a sync runner an async run with the same arguments', async () => {
    const seen: string[][] = []
    const sync = {
      run: (argv: string[]) => {
        seen.push(argv)
        return { exitCode: 0, stdout: 'wrapped', stderr: '' }
      },
    }
    const r = await asAsync(sync).run(['a', 'b'], { cwd: CWD })
    expect(r.stdout).toBe('wrapped')
    expect(seen).toEqual([['a', 'b']])
  })
})

describe('public surface', () => {
  test('gate is internal; REF_FORMAT and parseRefRows stay', async () => {
    for (const entry of ['../src/index.ts', '../src/client.ts']) {
      const mod = (await import(entry)) as Record<string, unknown>
      expect('gate' in mod).toBe(false)
      expect(typeof mod['REF_FORMAT']).toBe('string')
      expect(typeof mod['parseRefRows']).toBe('function')
    }
  })

  test('the client.ts entry leaves out the URL parsers, remote matching and the checkout walks', async () => {
    const mod = (await import('../src/client.ts')) as Record<string, unknown>
    for (const name of [
      'parseGitUrl',
      'gitSshUrl',
      'parseRemoteRepo',
      'parseRepoRef',
      'readRemote',
      'sshAliasResolver',
      'isSshRemote',
      'sameRepo',
      'checkoutRoot',
    ]) {
      expect(name in mod).toBe(false)
    }
  })

  test('types used in public signatures are exported', () => {
    // A compile-time check: each name must resolve from the entry.
    const status: StatusEntry = { x: 'M', y: ' ', path: 'a' }
    const clean: CleanOptions = { directories: true }
    const check: DiffCheckOptions = { paths: [] }
    const result: DiffCheckResult = { ok: true, output: '' }
    const flags: CommitFlags = { amend: false }
    const diff: DiffTextOptions = { staged: true }
    const fixture: MakeBareAndWorkerOptions & MakeOriginAndCheckoutOptions = {}
    const shapes: Array<keyof BareAndWorker | keyof OriginAndCheckout> = ['parent', 'origin']
    const scope: ConfigScope = 'global'
    const configGet: ConfigGetOptions = { scope }
    const remoteUrl: RemoteGetUrlOptions = { push: true }
    const worktreeAdd: WorktreeAddOptions = { branch: 'b', resetBranch: true }
    const push: PushOptions = { delete: true }
    const setHead: RemoteSetHeadOptions = { auto: true }
    const setBranches: RemoteSetBranchesOptions = { add: true }
    const gc: GcOptions = { prune: false }
    const statusEntries: StatusEntriesOptions = { ignored: true }
    const hashObject: HashObjectOptions = { write: true }
    const mktree: MktreeEntry = { mode: '100644', sha: 'a'.repeat(40), path: 'a' }
    const updateRef: UpdateRefOptions = { oldSha: null }
    expect([
      status,
      clean,
      check,
      result,
      flags,
      diff,
      fixture,
      shapes,
      configGet,
      remoteUrl,
      worktreeAdd,
      push,
      setHead,
      setBranches,
      gc,
      statusEntries,
      hashObject,
      mktree,
      updateRef,
    ]).toHaveLength(19)
  })

  test('the backend seam is marked experimental', () => {
    const source = readFileSync(new URL('../src/backend.ts', import.meta.url), 'utf8')
    for (const name of [
      'export type GitRequest =',
      'export interface GitResults',
      'export interface GitBackend',
      'export function partialBackend',
    ]) {
      const at = source.indexOf(name)
      expect(at).toBeGreaterThan(0)
      const doc = source.slice(source.lastIndexOf('/**', at), at)
      expect(doc).toContain('@experimental')
    }
  })

  test('the README lists the same experimental items as the TSDoc tags', () => {
    const source = readFileSync(new URL('../src/backend.ts', import.meta.url), 'utf8')
    const tagged = new Set<string>()
    for (const m of source.matchAll(
      /@experimental[\s\S]*?\*\/\s*export (?:type|interface|function) (\w+)/g,
    )) {
      tagged.add(m[1]!)
    }
    const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8')
    const line = readme.split('\n- ').find((item) => item.includes('experimental.'))!
    const listed = new Set(
      [...line.split('experimental.')[0]!.matchAll(/`(\w+)`/g)].map((m) => m[1]!),
    )
    expect([...listed].sort()).toEqual([...tagged].sort())
  })
})

describe('0.25 surface', () => {
  test('the new types resolve from the package entry and from ./client', () => {
    type FromEntry = [
      Entry.GitEnv,
      Entry.GitConfigEntry,
      Entry.IgnoreSubmodules,
      Entry.StatusReport,
      Entry.StatusReportEntry,
      Entry.StatusReportOptions,
      Entry.SubmoduleStatus,
      Entry.RepoState,
      Entry.CachedCheckout,
      Entry.GitInstall,
      Entry.GitInstallOptions,
      Entry.LogOnelineOptions,
      Entry.RestoreOptions,
      Entry.RevertOptions,
      Entry.ShortShaOptions,
      Entry.Upstream,
      Entry.CheckoutIndexOptions,
      Entry.ConfigEntry,
      Entry.HashObjectFileOptions,
      Entry.MaintenanceRunOptions,
      Entry.ObjectFormat,
      Entry.ObjectType,
      Entry.PrunedWorktree,
      Entry.PullOptions,
      Entry.ReflogEntry,
      Entry.ReflogOptions,
      Entry.RemoteUrls,
      Entry.RmCachedOptions,
      Entry.SubmoduleSyncOptions,
      Entry.WorktreeLockOptions,
      Entry.WorktreePruneOptions,
      Entry.GitDirs,
      Entry.GitDirsFs,
      Entry.ResolveGitDirsOptions,
      Entry.RevSelection,
    ]
    type FromClient = [Client.StatusReport, Client.GitDirs, Client.GitEnv, Client.RemoteUrls]
    const count: FromEntry['length'] = 35
    const client: FromClient['length'] = 4
    expect([count, client]).toEqual([35, 4])
  })

  test('the new values are exported from both entries', async () => {
    for (const entry of ['../src/index.ts', '../src/client.ts']) {
      const mod = (await import(entry)) as Record<string, unknown>
      for (const name of [
        'resolveGitDirs',
        'nodeGitDirsFs',
        'gitInstall',
        'emptyTreeId',
        'EMPTY_TREE_SHA1',
        'EMPTY_TREE_SHA256',
        'parseStatusV2',
      ]) {
        expect(name in mod, `${name} in ${entry}`).toBe(true)
      }
    }
  })
})
