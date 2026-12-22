/**
 * One example per export, written the way a consumer writes it: the package is
 * imported by name. The README's snippets are these bodies.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'

import {
  createLinkResolver,
  createVaultIndex,
  extractInlineTags,
  extractLinks,
  parseFrontmatter,
  scanVault,
  type CreateVaultIndexOptions,
  type ExternalNote,
  type FileMeta,
  type LinkRef,
  type ScanOptions,
  type VaultIndex,
  type VaultNote,
} from '@osdlc/markdown-corpus'

/** Runs `body` with a scratch vault holding `files`. */
async function withVault(
  files: Record<string, string>,
  body: (root: string) => Promise<void>,
): Promise<void> {
  const root = await mkdtemp(join(tmpdir(), 'markdown-corpus-example-'))
  try {
    for (const [name, text] of Object.entries(files)) await writeFile(join(root, name), text)
    await body(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('scanVault returns each note with tags, links and backlinks', async () => {
  await withVault({ 'A.md': 'See [[B]] #idea\n', 'B.md': 'Body\n' }, async (root) => {
    const vault = await scanVault(root)
    expect(vault.notes.length).toBe(2)
    const b = vault.byPath.get('B.md')!
    expect(b.backlinks).toEqual(['A.md'])
  })
})

test('ScanOptions: leave non-markdown files out, pick a tag dialect', async () => {
  await withVault({ 'A.md': '#santé\n', 'pic.png': 'x' }, async (root) => {
    const options: ScanOptions = { includeNonMarkdown: false, tagDialect: 'ascii' }
    const vault = await scanVault(root, options)
    expect(vault.notes.map((n) => n.file.path)).toEqual(['A.md'])
    expect(vault.notes[0]!.tags).toEqual(['sant'])
  })
})

test('createVaultIndex builds an index from note data with no disk scan', () => {
  const notes: ExternalNote[] = [
    { path: 'a.md', links: ['b'], tags: ['x'] },
    { path: 'b.md', frontmatter: { title: 'B' } },
  ]
  const options: CreateVaultIndexOptions = { resolveLinks: true }
  const index: VaultIndex = createVaultIndex(notes, options)
  expect(index.byPath.get('b.md')!.backlinks).toEqual(['a.md'])
  expect(index.byPath.get('a.md')!.links[0]!.path).toBe('b.md')
})

test('createLinkResolver resolves a target by the scanner rules', () => {
  const index = createVaultIndex([{ path: 'notes/plan.md' }, { path: 'notes/sub/other.md' }])
  const resolve = createLinkResolver(index)
  expect(resolve('plan')?.file.path).toBe('notes/plan.md')
  const from: VaultNote = index.byPath.get('notes/plan.md')!
  expect(resolve('./sub/other', from)?.file.path).toBe('notes/sub/other.md')
  expect(resolve('missing')).toBeNull()
})

test('parseFrontmatter reads the YAML block, or {} when there is none', () => {
  expect(parseFrontmatter('---\ntitle: Plan\ntags: [a, b]\n---\nBody')).toEqual({
    title: 'Plan',
    tags: ['a', 'b'],
  })
  expect(parseFrontmatter('no frontmatter')).toEqual({})
})

test('extractInlineTags finds #tags outside code', () => {
  expect(extractInlineTags('a #idea and `#not` and #nested/tag')).toEqual(['idea', 'nested/tag'])
})

test('extractLinks separates wikilinks from embeds', () => {
  const { links, embeds } = extractLinks('See [[Plan|the plan]] and ![[diagram.png]]')
  const link: LinkRef = links[0]!
  expect(link).toEqual({ target: 'Plan', path: null, display: 'the plan' })
  expect(embeds[0]!.target).toBe('diagram.png')
})

test('FileMeta describes the file of each note', () => {
  const index = createVaultIndex([{ path: 'a/b/note.md', size: 12 }])
  const file: FileMeta = index.notes[0]!.file
  expect(file).toMatchObject({
    name: 'note.md',
    basename: 'note',
    path: 'a/b/note.md',
    folder: 'a/b',
    ext: 'md',
    size: 12,
  })
})
