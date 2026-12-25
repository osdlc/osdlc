import { test } from 'vitest'
import assert from 'node:assert/strict'
import type { VaultIndex, VaultNote } from '@osdlc/markdown-corpus'
import { buildGraph } from '../src/build.ts'
import { fromVaultIndex } from '../src/from-vault-index.ts'

function note(
  path: string,
  overrides: Partial<Omit<VaultNote, 'file'>> & { size?: number } = {},
): VaultNote {
  const lastSlash = path.lastIndexOf('/')
  const name = lastSlash === -1 ? path : path.slice(lastSlash + 1)
  const lastDot = name.lastIndexOf('.')
  return {
    file: {
      name,
      basename: lastDot === -1 ? name : name.slice(0, lastDot),
      path,
      folder: lastSlash === -1 ? '' : path.slice(0, lastSlash),
      ext: lastDot === -1 ? '' : name.slice(lastDot + 1),
      size: overrides.size ?? 10,
      ctime: new Date(1000),
      mtime: new Date(2000),
    },
    properties: overrides.properties ?? {},
    tags: overrides.tags ?? [],
    links: overrides.links ?? [],
    embeds: overrides.embeds ?? [],
    backlinks: overrides.backlinks ?? [],
  }
}

function vaultIndex(notes: VaultNote[]): VaultIndex {
  return { root: '/vault', notes, byPath: new Map(notes.map((n) => [n.file.path, n])) }
}

test('fromVaultIndex: notes, attachments, and links convert to the neutral input', () => {
  const index = vaultIndex([
    note('Garden/Trees/birch.md', {
      properties: {
        title: 'Birch',
        tags: ['shade'],
        companions: '[[downy-birch]]',
        nested: { drop: 1 },
      },
      tags: ['shade'],
      links: [{ target: 'downy-birch', path: 'Garden/Trees/downy-birch.md', display: null }],
      embeds: [{ target: 'pic.jpeg', path: '_attachments/pic.jpeg', display: null }],
    }),
    note('Garden/Trees/downy-birch.md', {
      links: [{ target: 'paper-birch', path: null, display: null }],
    }),
    note('_attachments/pic.jpeg', { size: 9 }),
    note('_attachments/notes.txt'), // not a known attachment extension
  ])

  const { notes, attachments } = fromVaultIndex(index)
  assert.equal(notes.length, 2)
  assert.deepEqual(attachments, [
    { path: '_attachments/pic.jpeg', size: 9, mtime: 2000, ctime: 1000 },
  ])

  const birch = notes[0]
  // Narrows the type and names the failure if the list is empty, in place of
  // a non-null assertion at every use below.
  assert.ok(birch)
  assert.equal(birch.title, 'Birch')
  // title/tags promoted out of fm; nested objects dropped; link string kept
  assert.deepEqual(birch.frontmatter, { companions: '[[downy-birch]]' })
  assert.deepEqual(birch.bodyLinks, [
    { target: 'downy-birch' },
    { target: 'pic.jpeg', embed: true },
  ])
  assert.deepEqual(birch.frontmatterLinks, [{ target: 'downy-birch', field: 'companions' }])
  assert.deepEqual(birch.tags, ['shade'])
  assert.equal(birch.mtime, 2000)

  // and the converted input builds the expected graph end to end
  const graph = buildGraph(notes, { attachments })
  const kinds = graph.edges.map((e) => e.kind).sort()
  assert.deepEqual(kinds, ['embed', 'frontmatter', 'wikilink', 'wikilink'])
  assert.equal(graph.stats.unresolvedLinks, 1) // paper-birch → ghost
  assert.ok(graph.nodes.some((n) => n.id === '_attachments/pic.jpeg' && n.type === 'attachment'))
})
