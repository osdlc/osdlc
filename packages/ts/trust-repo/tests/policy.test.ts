/**
 * The trust policy (`../src/policy.ts`) without git: glob matching, the marker →
 * path → owner precedence, and the injected `ownerOf`/`expandPath` callbacks.
 * `git.test.ts` tests the git-backed `ownerOf`.
 */

import { afterEach, describe, expect, test } from 'vitest'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { pathGlobToRegExp, policyDecision, policyExecGate, trustDecision } from '../src/policy.ts'
import { trustStore, type TrustStore } from '../src/store.ts'

const dirs: string[] = []
function tmp(): string {
  // `.native` gives the long form of a Windows 8.3 name, as the store's resolve does.
  const d = realpathSync.native(mkdtempSync(join(tmpdir(), 'trust-repo-policy-')))
  dirs.push(d)
  return d
}
const freshStore = () => trustStore({ tool: 'policy-test', dir: tmp() })

afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
})

describe('pathGlobToRegExp', () => {
  test('** crosses segments, * and ? stay inside one', () => {
    expect(pathGlobToRegExp('/a/**/c').test('/a/c')).toBe(true)
    expect(pathGlobToRegExp('/a/**/c').test('/a/x/y/c')).toBe(true)
    expect(pathGlobToRegExp('/a/*/c').test('/a/x/y/c')).toBe(false)
    expect(pathGlobToRegExp('/a/?').test('/a/x')).toBe(true)
    expect(pathGlobToRegExp('/a/?').test('/a/xy')).toBe(false)
    expect(pathGlobToRegExp('/a.b/**').test('/aXb/c')).toBe(false)
  })

  test('**/ matches whole segments only', () => {
    const re = pathGlobToRegExp('/w/**/trusted')
    expect(re.test('/w/trusted')).toBe(true)
    expect(re.test('/w/x/trusted')).toBe(true)
    expect(re.test('/w/untrusted')).toBe(false)
    expect(re.test('/w/x/untrusted')).toBe(false)
  })
})

describe('pathGlobToRegExp characters', () => {
  test('** and * cross a newline in a folder name', () => {
    expect(pathGlobToRegExp('/w/**').test('/w/a\nb/c')).toBe(true)
    expect(pathGlobToRegExp('/w/**/c').test('/w/a\nb/c')).toBe(true)
    expect(pathGlobToRegExp('/w/*/c').test('/w/a\nb/c')).toBe(true)
    expect(pathGlobToRegExp('/w/a').test('/w/a\n')).toBe(false)
  })

  test('? is one character, also one outside the Basic Multilingual Plane', () => {
    expect(pathGlobToRegExp('/w/?').test('/w/\u{1F600}')).toBe(true)
    expect(pathGlobToRegExp('/w/?').test('/w/\u{1F600}x')).toBe(false)
    expect(pathGlobToRegExp('/w/\u{1F600}?').test('/w/\u{1F600}x')).toBe(true)
  })

  test('every regular-expression character is literal', () => {
    const name = '/w/a.b+c^d${e}(f)|[g]\\h-i,j#k'
    expect(pathGlobToRegExp(name).test(name)).toBe(true)
    expect(pathGlobToRegExp(name).test(name.replace('.', 'X'))).toBe(false)
  })
})

describe('policyDecision', () => {
  test('paths: matches through an injected expandPath, literally without one', async () => {
    const home = tmp()
    const child = join(home, 'Developer', 'dev')
    mkdirSync(child, { recursive: true })
    const expandPath = (raw: string): string => raw.replace('{dev}', join(home, 'Developer'))
    expect(
      await policyDecision(child, { paths: ['{dev}/**'], owners: [] }, { expandPath }),
    ).toEqual({
      trusted: true,
      by: 'path',
      rule: '{dev}/**',
      scope: '*',
    })
    expect(await policyDecision(child, { paths: [`${home}/**`], owners: [] })).toMatchObject({
      by: 'path',
    })
    expect(await policyDecision(home, { paths: [`${home}/**`], owners: [] })).toEqual({
      trusted: false,
      by: null,
    })
  })

  test('a symlinked root matches on its resolved path', async () => {
    const home = tmp()
    const actual = join(home, 'real')
    mkdirSync(actual)
    symlinkSync(actual, join(home, 'link'))
    expect(
      (await policyDecision(join(home, 'link'), { paths: [`${home}/real`], owners: [] })).trusted,
    ).toBe(true)
  })

  test('owners: match the injected ownerOf, case-insensitively, and never without one', async () => {
    const root = tmp()
    const ownerOf = (): string => 'AcmeOwner'
    expect(await policyDecision(root, { paths: [], owners: ['acmeowner'] }, { ownerOf })).toEqual({
      trusted: true,
      by: 'owner',
      rule: 'acmeowner',
      scope: '*',
    })
    expect(await policyDecision(root, { paths: [], owners: ['acmeowner'] })).toEqual({
      trusted: false,
      by: null,
    })
    expect(
      await policyDecision(root, { paths: [], owners: ['acmeowner'] }, { ownerOf: () => null }),
    ).toEqual({ trusted: false, by: null })
  })

  test('owners: an entry matches the host as well as the owner', async () => {
    const root = tmp()
    const owners = async (entries: string[], owner: string): Promise<boolean> =>
      (await policyDecision(root, { paths: [], owners: entries }, { ownerOf: () => owner })).trusted
    // A bare entry is a GitHub owner, and a bare ownerOf answer is too.
    expect(await owners(['acme'], 'github.com/Acme')).toBe(true)
    expect(await owners(['acme'], 'acme')).toBe(true)
    expect(await owners(['GitHub.com/acme'], 'acme')).toBe(true)
    // The same owner name on another host is someone else.
    expect(await owners(['acme'], 'gitlab.com/acme')).toBe(false)
    expect(await owners(['github.com/acme'], 'bitbucket.org/acme')).toBe(false)
    expect(await owners(['gitlab.com/acme'], 'gitlab.com/ACME')).toBe(true)
    expect(await owners(['gitlab.com/acme'], 'github.com/acme')).toBe(false)
    // Entries are trimmed and compared without case, host included.
    expect(await owners(['  GitLab.COM/Acme  '], 'gitlab.com/acme')).toBe(true)
    expect(await owners([' Acme '], 'GITHUB.COM/acme')).toBe(true)
  })
})

describe('trustDecision and policyExecGate', () => {
  test('a marker grant wins over a matching policy', async () => {
    const store = freshStore()
    const root = tmp()
    const policy = { paths: [root], owners: [] }
    expect((await policyDecision(root, policy)).by).toBe('path')
    await store.trust(root)
    expect(await trustDecision(store, root, policy)).toEqual({
      trusted: true,
      by: 'marker',
      scope: '*',
    })
  })

  test('with no marker it falls through to policy; with neither it is untrusted', async () => {
    const store = freshStore()
    const root = tmp()
    expect(await trustDecision(store, root, { paths: [root], owners: [] })).toMatchObject({
      by: 'path',
    })
    expect(await trustDecision(store, root, { paths: [], owners: [] })).toEqual({
      trusted: false,
      by: null,
    })
  })

  test('the gate carries by and rule, and a policy grant records no marker', async () => {
    const store = freshStore()
    const root = tmp()
    const gate = await policyExecGate(
      store,
      { paths: [root], owners: [] },
      { root, configured: true },
    )
    expect(gate).toMatchObject({ allowExec: true, reason: 'allowed', by: 'path', rule: root })
    expect(await store.isTrusted(root)).toBe(false)
  })

  test('an untrusted root withholds execution; configured: false withholds a trusted one', async () => {
    const store = freshStore()
    const root = tmp()
    expect(
      await policyExecGate(store, { paths: [], owners: [] }, { root, configured: true }),
    ).toMatchObject({ allowExec: false, reason: 'untrusted', by: null })
    await store.trust(root)
    expect(
      await policyExecGate(store, { paths: [], owners: [] }, { root, configured: false }),
    ).toMatchObject({ allowExec: false, reason: 'configured-off', trusted: true, by: 'marker' })
  })
})

describe('an explicit flag: false', () => {
  test('decides the gate before any lookup: no marker read and no ownerOf call', async () => {
    const root = tmp()
    const real = freshStore()
    await real.trust(root)
    let reads = 0
    const store: TrustStore = {
      ...real,
      isTrusted: async (...args) => {
        reads += 1
        return real.isTrusted(...args)
      },
    }
    let lookups = 0
    const ownerOf = (): string => {
      lookups += 1
      return 'github.com/acme'
    }
    const gate = await policyExecGate(
      store,
      { paths: [], owners: ['acme'] },
      { root, configured: true, flag: false, scopes: ['mise', 'just'] },
      { ownerOf },
    )
    expect(gate).toMatchObject({
      allowExec: false,
      reason: 'configured-off',
      trusted: false,
      by: null,
      decisions: {},
      missing: [],
      scopes: ['mise', 'just'],
    })
    expect(reads).toBe(0)
    expect(lookups).toBe(0)
  })

  test('without the flag the owner rule is still looked up', async () => {
    const root = tmp()
    let lookups = 0
    const ownerOf = (): string => {
      lookups += 1
      return 'github.com/acme'
    }
    const gate = await policyExecGate(
      freshStore(),
      { paths: [], owners: ['acme'] },
      { root, configured: true },
      { ownerOf },
    )
    expect(gate).toMatchObject({ allowExec: true, by: 'owner', rule: 'acme' })
    expect(lookups).toBe(1)
  })
})

describe('per-scope decisions', () => {
  test('a scope marker trusts that scope only; a whole-repository marker trusts every scope', async () => {
    const store = freshStore()
    const root = tmp()
    const none = { paths: [], owners: [] }
    await store.trust(root, 'just')
    expect(await trustDecision(store, root, none, { scope: 'just' })).toEqual({
      trusted: true,
      by: 'marker',
      scope: 'just',
    })
    expect((await trustDecision(store, root, none, { scope: 'mise' })).trusted).toBe(false)
    expect((await trustDecision(store, root, none)).trusted).toBe(false)
    await store.trust(root)
    expect(await trustDecision(store, root, none, { scope: 'mise' })).toEqual({
      trusted: true,
      by: 'marker',
      scope: '*',
    })
  })

  test('a scope named after an Object.prototype member is an ordinary, untrusted scope', async () => {
    const root = tmp()
    const policy = { paths: [], owners: [], scopes: { just: { paths: [root], owners: [] } } }
    const store = freshStore()
    for (const scope of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect((await policyDecision(root, policy, { scope })).trusted).toBe(false)
      const gate = await policyExecGate(store, policy, { root, configured: true, scopes: [scope] })
      expect(gate).toMatchObject({ allowExec: false, missing: [scope] })
      expect(Object.keys(gate.decisions)).toEqual([scope])
    }
  })

  test('policy.scopes rules trust their scope only, after the top-level rules', async () => {
    const root = tmp()
    const policy = { paths: [], owners: [], scopes: { just: { paths: [root], owners: [] } } }
    expect(await policyDecision(root, policy, { scope: 'just' })).toEqual({
      trusted: true,
      by: 'path',
      rule: root,
      scope: 'just',
    })
    expect((await policyDecision(root, policy, { scope: 'mise' })).trusted).toBe(false)
    expect((await policyDecision(root, policy)).trusted).toBe(false)
    const both = { ...policy, owners: ['acme'] }
    expect(await policyDecision(root, both, { scope: 'just', ownerOf: () => 'acme' })).toEqual({
      trusted: true,
      by: 'owner',
      rule: 'acme',
      scope: '*',
    })
  })

  test('a scope is trimmed and checked, as the store does it', async () => {
    const root = tmp()
    const store = freshStore()
    const policy = { paths: [], owners: [], scopes: { just: { paths: [root], owners: [] } } }
    const byJust = { trusted: true, by: 'path', rule: root, scope: 'just' }
    expect(await policyDecision(root, policy, { scope: ' just ' })).toEqual(byJust)
    expect(await trustDecision(store, root, policy, { scope: 'just ' })).toEqual(byJust)
    expect(
      await policyExecGate(store, policy, { root, configured: true, scopes: ['just '] }),
    ).toMatchObject({ allowExec: true, by: 'path' })

    // A bad scope throws, whatever the top-level rules or a marker would say.
    await store.trust(root)
    const all = { paths: [root], owners: [] }
    for (const scope of ['', '  ', 'a\nb']) {
      await expect(policyDecision(root, all, { scope })).rejects.toThrow(TypeError)
      await expect(trustDecision(store, root, all, { scope })).rejects.toThrow(TypeError)
      await expect(
        policyExecGate(store, all, { root, configured: true, scopes: [scope] }),
      ).rejects.toThrow(TypeError)
    }
  })

  test('a policy.scopes key is trimmed too', async () => {
    const root = tmp()
    const rules = { paths: [root], owners: [] }
    const policy = { paths: [], owners: [], scopes: { ' just ': rules, ' * ': rules } }
    for (const scope of ['just', ' just ']) {
      expect(await policyDecision(root, policy, { scope })).toMatchObject({ scope: 'just' })
    }
    // `*` is no scope of its own: its rules are the top-level ones.
    expect((await policyDecision(root, policy)).trusted).toBe(false)
    expect((await policyDecision(root, policy, { scope: 'mise' })).trusted).toBe(false)
  })

  test('a scope owner rule matches its scope', async () => {
    const root = tmp()
    const policy = { paths: [], owners: [], scopes: { mise: { paths: [], owners: ['acme'] } } }
    expect(await policyDecision(root, policy, { scope: 'mise', ownerOf: () => 'acme' })).toEqual({
      trusted: true,
      by: 'owner',
      rule: 'acme',
      scope: 'mise',
    })
  })

  test('the gate needs every scope, and names the missing ones', async () => {
    const store = freshStore()
    const root = tmp()
    await store.trust(root, 'just')
    // A mise task runs mise too, so the caller asks for both.
    const gate = await policyExecGate(
      store,
      { paths: [], owners: [] },
      { root, configured: true, scopes: ['just', 'mise'] },
    )
    expect(gate).toMatchObject({
      allowExec: false,
      reason: 'untrusted',
      trusted: false,
      scopes: ['just', 'mise'],
      missing: ['mise'],
      by: null,
    })
    expect(gate.decisions['just']).toEqual({ trusted: true, by: 'marker', scope: 'just' })
    expect(gate.decisions['mise']).toEqual({ trusted: false, by: null })

    await store.trust(root, 'mise')
    expect(
      await policyExecGate(
        store,
        { paths: [], owners: [] },
        { root, configured: true, scopes: ['just', 'mise'] },
      ),
    ).toMatchObject({ allowExec: true, reason: 'allowed', missing: [], by: 'marker' })
  })

  test('the owner is looked up once for all scopes', async () => {
    const root = tmp()
    let lookups = 0
    const gate = await policyExecGate(
      freshStore(),
      { paths: [], owners: [], scopes: { a: { paths: [], owners: ['x'] } } },
      { root, configured: true, scopes: ['a', 'b', 'c'] },
      {
        ownerOf: () => {
          lookups += 1
          return null
        },
      },
    )
    expect(gate.missing).toEqual(['a', 'b', 'c'])
    expect(lookups).toBe(1)
  })

  test('an empty scope list is an error', async () => {
    await expect(
      policyExecGate(
        freshStore(),
        { paths: [], owners: [] },
        { root: tmp(), configured: true, scopes: [] },
      ),
    ).rejects.toThrow(TypeError)
  })
})
