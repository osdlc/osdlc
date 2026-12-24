/**
 * Walk and graph cases written against scratch trees rather than the shared
 * `mini-repo` fixture. The first group repeats the cases of the Rust peer's
 * `tests/scratch_trees.rs`, with the same expectations, so the two walkers keep
 * reading the same manifests the same way. Left out are the ones about Rust
 * alone: a relative root, a named pipe and toml's `preserve_order`.
 */

import { afterEach, describe, expect, test } from 'vitest'

import { applyContainment } from '../src/containment.ts'
import { buildDependencyGraph } from '../src/dependency-graph.ts'
import type { DependencyGraph, ManifestInfo } from '../src/manifest-model.ts'
import { walkManifests } from '../src/manifest-walk.ts'
import { buildSystemGraph } from '../src/system-graph-build.ts'
import { detectAndCollect, fixtureRoot, removeRoot } from './support.ts'

const roots: string[] = []
afterEach(async () => {
  await Promise.all(roots.splice(0).map(removeRoot))
})

async function tree(files: Record<string, string>): Promise<string> {
  const root = await fixtureRoot(files)
  roots.push(root)
  return root
}

const walk = async (files: Record<string, string>): Promise<ManifestInfo[]> =>
  walkManifests(await tree(files))

function at(manifests: ManifestInfo[], dir: string): ManifestInfo {
  const m = manifests.find((m) => m.dir === dir)
  if (m === undefined) throw new Error(`no manifest at dir "${dir}"`)
  return m
}

const edges = (graph: DependencyGraph): string[] => graph.edges.map((e) => `${e.from} -> ${e.to}`)

describe('the cases of the Rust peer', () => {
  test('cargo target-specific dependency tables are read', async () => {
    const manifests = await walk({
      'a/Cargo.toml':
        '[package]\nname = "a"\n\n' +
        '[target.\'cfg(unix)\'.dependencies]\nb = { path = "../b" }\n\n' +
        '[target.\'cfg(windows)\'.dev-dependencies]\nc = "1"\n\n' +
        '[target.x86_64-apple-darwin.build-dependencies]\nd = "2"\n',
      'b/Cargo.toml': '[package]\nname = "b"\n',
    })
    expect(at(manifests, 'a').deps.map((d) => [d.name, d.kind])).toEqual([
      ['b', 'prod'],
      ['c', 'dev'],
      ['d', 'build'],
    ])
    expect(edges(buildDependencyGraph(manifests))).toEqual(['a -> b'])
  })

  test('npm github shorthand is not a registry specifier', async () => {
    const manifests = await walk({
      'p/package.json':
        '{"name":"p","dependencies":{"gh":"user/repo","gh2":"user/repo#main","reg":"^1.0.0"}}',
    })
    expect(at(manifests, 'p').deps.map((d) => [d.name, d.specifierKind])).toEqual([
      ['gh', 'other'],
      ['gh2', 'other'],
      ['reg', 'registry'],
    ])
  })

  test('an empty manifest name raises no collision warning', async () => {
    const graph = buildDependencyGraph(
      await walk({
        'packages/a/package.json': '{"name":""}',
        'packages/b/package.json': '{"name":""}',
      }),
    )
    expect(graph.nodes.map((n) => n.id)).toEqual(['packages/a', 'packages/b'])
    expect(graph.warnings).toEqual([])
  })

  test('npm alias dependencies resolve to the real package', async () => {
    const manifests = await walk({
      'a/package.json': '{"name":"lodash"}',
      'b/package.json': '{"name":"real-pkg"}',
      'c/package.json': '{"name":"@scope/real"}',
      'app/package.json':
        '{"name":"app","dependencies":{"lodash":"npm:lodash-es@^4","alias":"npm:real-pkg@*","sc":"npm:@scope/real@^1","bare":"npm:@scope/real"}}',
    })
    // In key order (alias, bare, lodash, sc), not document order.
    expect(at(manifests, 'app').deps.map((d) => [d.name, d.specifier])).toEqual([
      ['real-pkg', 'npm:real-pkg@*'],
      ['@scope/real', 'npm:@scope/real'],
      ['lodash-es', 'npm:lodash-es@^4'],
      ['@scope/real', 'npm:@scope/real@^1'],
    ])
    expect(edges(buildDependencyGraph(manifests))).toEqual([
      'app -> @scope/real',
      'app -> @scope/real',
      'app -> real-pkg',
    ])
  })

  test('cargo publish = [] is private', async () => {
    const manifests = await walk({
      'c/Cargo.toml': '[package]\nname = "c"\npublish = []\n',
      'd/Cargo.toml': '[package]\nname = "d"\npublish = ["my-registry"]\n',
    })
    expect(at(manifests, 'c').private).toBe(true)
    expect(at(manifests, 'd').private).toBe(false)
  })

  test('workspace-inherited deps take the rename from [workspace.dependencies]', async () => {
    const manifests = await walk({
      'Cargo.toml':
        '[workspace]\nmembers = ["b", "user"]\n\n' +
        '[workspace.dependencies]\nbee = { package = "real-b", path = "b" }\nplain = "1"\n',
      'b/Cargo.toml': '[package]\nname = "real-b"\n',
      'user/Cargo.toml':
        '[package]\nname = "user"\n\n' +
        '[dependencies]\nbee = { workspace = true }\nplain = { workspace = true }\n',
    })
    expect(at(manifests, 'user').deps.map((d) => [d.name, d.specifierKind])).toEqual([
      ['real-b', 'workspace'],
      ['plain', 'workspace'],
    ])
    expect(edges(buildDependencyGraph(manifests))).toEqual(['user -> real-b'])
  })

  const inherits = '[dependencies]\nbee = { workspace = true }\n'

  test('the nearest [workspace] above a crate gives the rename, its own included', async () => {
    const manifests = await walk({
      'Cargo.toml': '[workspace.dependencies]\nbee = { package = "outer", version = "1" }\n',
      'a/Cargo.toml': `[package]\nname = "a"\n${inherits}`,
      'inner/Cargo.toml':
        `[package]\nname = "inner"\n${inherits}` +
        '[workspace.dependencies]\nbee = { package = "nearer", version = "1" }\n',
      'inner/b/Cargo.toml': `[package]\nname = "b"\n${inherits}`,
      // A nearer root without the rename ends the search: cargo reads one root.
      'plain/Cargo.toml': '[workspace]\n',
      'plain/c/Cargo.toml': `[package]\nname = "c"\n${inherits}`,
    })
    const dep = (dir: string) => at(manifests, dir).deps.map((d) => d.name)
    expect(dep('a')).toEqual(['outer'])
    expect(dep('inner')).toEqual(['nearer'])
    expect(dep('inner/b')).toEqual(['nearer'])
    expect(dep('plain/c')).toEqual(['bee'])
  })

  test('a non-string npm specifier is shown as its JSON', async () => {
    const manifests = await walk({
      'package.json': '{"dependencies":{"a":{"version":"1"},"b":["x"],"c":null}}',
    })
    expect(at(manifests, '').deps.map((d) => d.specifier)).toEqual([
      '{"version":"1"}',
      '["x"]',
      'null',
    ])
  })

  const depNames = (manifests: ManifestInfo[], dir = ''): string[] =>
    at(manifests, dir).deps.map((d) => d.name)

  test('a manifest that starts with a BOM is read', async () => {
    const manifests = await walk({
      'package.json': '\uFEFF{"name":"a"}',
      'c/Cargo.toml': '\uFEFF[package]\nname = "c"\n',
    })
    expect(manifests.map((m) => [m.name, m.error])).toEqual([
      ['a', null],
      ['c', null],
    ])
  })

  test('an alias whose name starts with a multi-byte letter loses its range', async () => {
    const manifests = await walk({
      'package.json': '{"dependencies":{"a":"npm:épkg@1","b":"workspace:épkg@*"}}',
    })
    expect(depNames(manifests)).toEqual(['épkg', 'épkg'])
  })

  test('a pnpm workspace alias goes by the package it points at', async () => {
    const manifests = await walk({
      'foo/package.json': '{"name":"foo"}',
      'ui/package.json': '{"name":"@acme/ui"}',
      'app/package.json':
        '{"name":"app","dependencies":{"a":"workspace:foo@*","b":"workspace:@acme/ui@^","foo":"workspace:^","@acme/ui":"workspace:../ui","p":"workspace:../a@b","q":"workspace:packages/@acme/ui"}}',
    })
    // In key order: @acme/ui, a, b, foo, p, q. A range or a path is no alias.
    expect(depNames(manifests, 'app')).toEqual(['@acme/ui', 'foo', '@acme/ui', 'foo', 'p', 'q'])
    expect(new Set(at(manifests, 'app').deps.map((d) => d.specifierKind))).toEqual(
      new Set(['workspace']),
    )
    expect(edges(buildDependencyGraph(manifests))).toEqual([
      'app -> @acme/ui',
      'app -> @acme/ui',
      'app -> foo',
      'app -> foo',
    ])
  })

  test('a Yarn npm: range is not an alias', async () => {
    const manifests = await walk({
      'package.json':
        '{"dependencies":{"a":"npm:^4.17.0","b":"npm:4.17.21","c":"npm:>=1 <3","d":"npm:*","e":"npm:7zip","f":"npm:7zip@1","g":"npm:~2","h":"npm:4"}}',
    })
    expect(depNames(manifests)).toEqual(['a', 'b', 'c', 'd', '7zip', '7zip', 'g', 'h'])
  })

  test('publish is inherited from [workspace.package]', async () => {
    const member = (name: string) => `[package]\nname = "${name}"\npublish = { workspace = true }\n`
    const manifests = await walk({
      'Cargo.toml': '[workspace.package]\npublish = false\n',
      'a/Cargo.toml': member('a'),
      'own/Cargo.toml': '[package]\nname = "own"\n',
      // The nearest `[workspace]` decides, its own package included.
      'open/Cargo.toml':
        '[package]\nname = "open"\npublish.workspace = true\n' +
        '[workspace.package]\npublish = ["my-registry"]\n',
      'open/b/Cargo.toml': member('b'),
      'none/Cargo.toml': '[workspace.package]\npublish = []\n',
      'none/c/Cargo.toml': member('c'),
      'unset/Cargo.toml': '[workspace]\n',
      'unset/d/Cargo.toml': member('d'),
    })
    expect(manifests.filter((m) => m.name !== null).map((m) => [m.dir, m.private])).toEqual([
      ['a', true],
      ['none/c', true],
      ['open', false],
      ['open/b', false],
      ['own', false],
      ['unset/d', false],
    ])
  })

  test('the deprecated [project] table is read as [package]', async () => {
    const manifests = await walk({
      'Cargo.toml': '[project]\nname = "old"\nversion = "0.1.0"\npublish = false\n',
      'both/Cargo.toml': '[project]\nname = "old"\n[package]\nname = "new"\n',
    })
    expect(at(manifests, '')).toMatchObject({ name: 'old', version: '0.1.0', private: true })
    expect(at(manifests, 'both').name).toBe('new')
  })

  test('a manifest cannot take a synthetic id', async () => {
    const manifests = await walk({
      'a/package.json': '{"name":"repo:root"}',
      'b/package.json':
        '{"name":"external:node","dependencies":{"external:node":"1","repo:root":"1","external:rust":"1"}}',
    })
    const graph = buildDependencyGraph(manifests, { includeExternal: true })
    applyContainment(graph)
    expect(graph.nodes.map((n) => [n.id, n.parent])).toEqual([
      ['repo:root', null],
      ['a', 'repo:root'],
      ['b', 'repo:root'],
      ['external:node', null],
      ['external:rust#external', 'external:node'],
    ])
    expect(graph.warnings).toEqual([
      'id collision: "repo:root" (a) already taken — using "a"',
      'id collision: "external:node" (b) already taken — using "b"',
    ])
    expect(edges(graph)).toEqual(['b -> a', 'b -> b', 'b -> external:rust#external'])
  })

  // Windows allows no `:` in a file name.
  test.skipIf(process.platform === 'win32')(
    "a directory cannot take an external group's id",
    async () => {
      const manifests = await walk({
        'external:node/a/package.json': '{"dependencies":{"x":"1"}}',
        'external:node/b/package.json': '{}',
      })
      const graph = buildDependencyGraph(manifests, { includeExternal: true })
      applyContainment(graph)
      expect(graph.nodes.map((n) => n.id)).toEqual([
        'repo:root',
        'external:node/a',
        'external:node/b',
        'external:node#group',
        'external:node',
        'x',
      ])
    },
  )
})

describe('beyond the shared cases', () => {
  test('an empty name takes no dependency key and keeps its place in the payload', async () => {
    const root = await tree({
      'a/package.json': '{"name":""}',
      'b/package.json': '{"name":""}',
    })
    const graph = await buildSystemGraph(root)
    expect(graph.warnings).toEqual([])
    expect(graph.nodes.filter((n) => n.kind === 'package').map((n) => n.label)).toEqual(['a', 'b'])
  })

  test('an alias under a well-known key still marks the language', async () => {
    const root = await tree({
      'package.json': '{"devDependencies":{"typescript":"npm:@example/typescript-fork@^5"}}',
    })
    const { profile } = await detectAndCollect(root, { discovery: 'walk' })
    expect(profile.languages).toEqual(['typescript'])
  })
})
