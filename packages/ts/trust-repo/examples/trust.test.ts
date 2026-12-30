/**
 * The package used the way a consumer uses it: through the package name
 * only. Every export of `@osdlc/trust-repo` appears here at least once.
 * `tests/exports.test.ts` checks that.
 */

import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'

import { afterEach, beforeEach, expect, test } from 'vitest'

import {
  envVars,
  expandTilde,
  expandTrustPath,
  normalizeTrustPath,
  pathGlobToRegExp,
  policyDecision,
  policyExecGate,
  parseTrustRepo,
  parseTrustScope,
  resolveExecGate,
  resolveTrustRoot,
  trustDecision,
  trustStore,
  trustStoreDir,
  TrustStoreInRepositoryError,
  TRUST_MARKER_DIR,
  WHOLE_REPO_SCOPE,
  withheldHint,
  xdgHome,
  homeDir,
  type ExecGate,
  type ExpandTrustPathOptions,
  type PolicyBy,
  type PolicyDecision,
  type PolicyDecisionOptions,
  type PolicyExecGate,
  type ResolveExecGateArgs,
  type TrustBy,
  type TrustDecision,
  type TrustGrant,
  type TrustKey,
  type TrustKeyKind,
  type TrustPlatform,
  type TrustPolicy,
  type TrustRepoKey,
  type TrustResult,
  type TrustRules,
  type TrustStore,
  type TrustStoreOptions,
  type TrustVendorDirs,
} from '@osdlc/trust-repo'
import { originOwner } from '@osdlc/trust-repo/git'

let home: string
let repo: string
let options: TrustStoreOptions
let store: TrustStore
beforeEach(() => {
  // `.native` gives the long form of a Windows 8.3 name, as the store's resolve does.
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'trust-example-')))
  repo = join(home, 'work', 'app')
  mkdirSync(repo, { recursive: true })
  // Inject env and home so the example never touches the real trust store.
  options = { tool: 'tooly', env: {}, home }
  store = trustStore(options)
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

test('where the store lives: XDG state, one directory per tool', () => {
  expect(xdgHome({ XDG_STATE_HOME: '~/s' }, home, 'XDG_STATE_HOME', '.local', 'state')).toBe(
    join(home, 's'),
  )
  expect(trustStoreDir('tooly', {}, home)).toBe(join(home, '.local', 'state', 'tooly', 'trusted'))
  expect(store.dir().endsWith(join('tooly', TRUST_MARKER_DIR))).toBe(true)
  // The default home is always absolute, even when HOME is relative.
  expect(isAbsolute(homeDir())).toBe(true)
})

test('a tool under a family root keeps its own store, which starts empty', async () => {
  const vendorDirs: TrustVendorDirs = { vendor: 'osdlc', envVars: envVars('OSDLC') }
  const env = { XDG_STATE_HOME: join(home, '.local', 'state') }
  // A release before vendorDirs kept pr-update's markers here.
  await trustStore({ tool: 'pr-update', env, home }).trust(repo)

  // Opting in reads only the new place: the person runs `trust` again, once.
  const prUpdate = trustStore({ tool: 'osdlc', app: 'pr-update', vendorDirs, env, home })
  expect(await prUpdate.isTrusted(repo)).toBe(false)
  await prUpdate.trust(repo)
  expect(await prUpdate.isTrusted(repo)).toBe(true)
  const other = trustStore({ tool: 'osdlc', app: 'other-tool', vendorDirs, env, home })
  expect(await other.isTrusted(repo)).toBe(false)
  // `<PREFIX>_ROOT` places the store with every other machine-local file.
  expect(
    trustStoreDir({ tool: 'osdlc', app: 'pr-update', vendorDirs, env: { OSDLC_ROOT: home }, home }),
  ).toBe(join(home, 'state', 'osdlc', 'pr-update', TRUST_MARKER_DIR))
})

test('trust a repository once, and the answer is remembered', async () => {
  expect(await store.isTrusted(repo)).toBe(false)
  const result: TrustResult = await store.trust(repo)
  expect(result.alreadyTrusted).toBe(false)
  expect(result.root).toBe(await resolveTrustRoot(repo))
  expect(await store.isTrusted(repo)).toBe(true)
  expect(await store.list()).toEqual([result.root])
  expect(await store.untrust(repo)).toBe(true)
  expect(await store.isTrusted(repo)).toBe(false)
})

test('the gate combines the configured value, a per-run flag and the store', async () => {
  const args: ResolveExecGateArgs = { root: repo, configured: true }
  const untrusted: ExecGate = await resolveExecGate(store, args)
  expect(untrusted).toMatchObject({ allowExec: false, reason: 'untrusted' })
  expect(await resolveExecGate(store, { ...args, flag: true })).toMatchObject({
    allowExec: true,
    reason: 'allowed-by-flag',
  })
  await store.trust(repo)
  expect(await resolveExecGate(store, args)).toMatchObject({ allowExec: true, reason: 'allowed' })
})

test('the hint every surface shows when the gate withholds', () => {
  expect(withheldHint('tooly', { verb: 'repo trust', flag: '--trust' })).toBe(
    'this repository is not trusted — run "tooly repo trust" to trust it, or pass --trust for this run only',
  )
})

test('a standing policy trusts by path glob or by owner', async () => {
  const policy: TrustPolicy = { paths: [`${home}/work/**`], owners: ['example-org'] }
  expect(pathGlobToRegExp('/a/**/c').test('/a/b/c')).toBe(true)

  const byPath: PolicyDecision = await policyDecision(repo, policy)
  const pathBy: PolicyBy | null = byPath.by
  expect(pathBy).toBe('path')

  const elsewhere = join(home, 'other')
  mkdirSync(elsewhere)
  const withOwner: PolicyDecisionOptions = { ownerOf: () => 'Example-Org' }
  expect(await policyDecision(elsewhere, policy, withOwner)).toMatchObject({ by: 'owner' })
  expect(await policyDecision(elsewhere, policy)).toEqual({ trusted: false, by: null })

  const decision: TrustDecision = await trustDecision(store, repo, { paths: [], owners: [] })
  expect(decision).toEqual({ trusted: false, by: null })
  await store.trust(repo)
  const marker: TrustBy | null = (await trustDecision(store, repo, policy)).by
  expect(marker).toBe('marker')

  const gate = await policyExecGate(
    store,
    { paths: [`${home}/work/**`], owners: [] },
    { root: elsewhere, configured: true },
  )
  expect(gate).toMatchObject({ allowExec: false, by: null })
})

test('grant one tool, and gate on every tool a command runs', async () => {
  // A mise task runs mise as well as the task, so both scopes are asked for.
  await store.trust(repo, 'just')
  const gate: PolicyExecGate = await policyExecGate(
    store,
    { paths: [], owners: [] },
    { root: repo, configured: true, scopes: ['just', 'mise'] },
  )
  expect(gate).toMatchObject({ allowExec: false, missing: ['mise'] })

  await store.trust(repo, 'mise')
  const grants: TrustGrant[] = await store.listGrants()
  expect(grants.map((g) => g.scope)).toEqual(['just', 'mise'])
  expect(await store.list()).toEqual([])

  // A whole-repository grant covers every tool. It takes no scope: `'*'` as a
  // typed scope is refused, so a `--scope` value cannot widen into one.
  await store.untrustAll(repo)
  expect((await store.trust(repo)).scope).toBe(WHOLE_REPO_SCOPE)
  expect(() => parseTrustScope('*')).toThrow(TypeError)
  expect(parseTrustScope(' just ')).toBe('just')
  expect(await store.isTrusted(repo, 'cargo')).toBe(true)
  expect(await store.tighten()).toEqual([])
})

test('trust a cloned repository by its name, not its folder', async () => {
  // A clone's folder changes each time it is made again; its name does not.
  const api: TrustRepoKey = { repo: parseTrustRepo('GitHub.com/Acme/API') }
  expect(api.repo).toBe('github.com/acme/api')
  const result: TrustResult = await store.trust(api, 'just')
  expect(result).toMatchObject({ root: 'github.com/acme/api', kind: 'repo', scope: 'just' })
  expect(await store.isTrusted(api, 'just')).toBe(true)

  // A folder named like the repository is still a path, with its own grants.
  const lookalike: TrustKey = join(home, 'github.com', 'acme', 'api')
  expect(await store.isTrusted(lookalike, 'just')).toBe(false)
  await store.trust(repo)
  const kinds: TrustKeyKind[] = (await store.listGrants()).map((g) => g.kind)
  expect(kinds).toEqual(['path', 'repo'])

  // The gate and the policy take the key too. `owners` reads the key's own owner.
  const gate = await resolveExecGate(store, { root: api, configured: true, scopes: ['just'] })
  expect(gate).toMatchObject({ allowExec: true, root: 'github.com/acme/api' })
  const policy: TrustPolicy = { paths: [], owners: ['acme'] }
  expect(await policyDecision({ repo: 'github.com/acme/web' }, policy)).toMatchObject({
    trusted: true,
    by: 'owner',
  })
})

test('per-tool rules in the policy', async () => {
  const rules: TrustRules = { paths: [`${home}/work/**`], owners: [] }
  const policy: TrustPolicy = { paths: [], owners: [], scopes: { just: rules } }
  expect(await policyDecision(repo, policy, { scope: 'just' })).toMatchObject({
    trusted: true,
    scope: 'just',
  })
  expect((await policyDecision(repo, policy, { scope: 'mise' })).trusted).toBe(false)
})

test('share a grant with worktrees, and keep the store outside the repository', async () => {
  const shared = trustStore({ ...options, shareWorktrees: true })
  expect(await shared.isTrusted(repo)).toBe(false)

  const inside = trustStore({ tool: 'tooly', dir: join(repo, '.trust') })
  await expect(inside.trust(repo)).rejects.toThrow(TrustStoreInRepositoryError)
})

test('expand a paths glob, and match on Windows', async () => {
  expect(expandTilde('~/work', home)).toBe(join(home, 'work'))
  expect(await expandTrustPath('~/work/**', home)).toBe(
    `${await resolveTrustRoot(join(home, 'work'))}/**`,
  )

  const platform: TrustPlatform = 'win32'
  const opts: ExpandTrustPathOptions = { platform, resolveRoot: (p) => p }
  expect(await expandTrustPath('~\\src\\**', 'C:\\Users\\me', opts)).toBe('c:/Users/me/src/**')
  expect(normalizeTrustPath('C:\\Users\\me\\src\\app', platform)).toBe('c:/Users/me/src/app')
})

test('the git-backed owner lookup for the owners rule', async () => {
  // Not a git repository, so there is no origin to read.
  expect(originOwner(repo)).toBeNull()
  expect(
    await policyDecision(repo, { paths: [], owners: ['example-org'] }, { ownerOf: originOwner }),
  ).toEqual({ trusted: false, by: null })
})
