import { test } from 'vitest'
import assert from 'node:assert/strict'
import { buildGraph, deriveType, type GraphSourceNote } from '../src/build.ts'

/** Inline fixture: wikilinks (deduped), a frontmatter link, an embed to an
 *  attachment, a tag, an unresolved target, a self-link, and an orphan. */
const notes: GraphSourceNote[] = [
  {
    path: 'Garden/Trees/birch.md',
    title: 'Birch',
    frontmatter: { companions: ['[[downy-birch]]'] },
    tags: ['shade'],
    bodyLinks: [{ target: 'downy-birch' }, { target: 'downy-birch' }],
    frontmatterLinks: [{ target: 'downy-birch', field: 'companions' }],
    size: 120,
    wordCount: 8,
    mtime: 1_700_000_000_000,
  },
  {
    path: 'Garden/Trees/downy-birch.md',
    title: 'Downy Birch',
    bodyLinks: [{ target: 'paper-birch' }],
  },
  {
    path: 'Journal/day-one.md',
    title: 'Day One',
    bodyLinks: [{ target: 'pic.jpeg', embed: true }, { target: 'day-one' }],
  },
  { path: 'Journal/orphan.md', title: 'Orphan' },
]

const attachments = [
  { path: '_attachments/pic.jpeg', size: 9, mtime: 5000, ctime: 4000 },
  { path: '_attachments/unused.png', size: 9 },
]

test('build: nodes carry title, folder, dir, derived type, tags, fm', () => {
  const graph = buildGraph(notes, { attachments })
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))

  const birch = byId.get('Garden/Trees/birch')!
  assert.equal(birch.title, 'Birch')
  assert.equal(birch.folder, 'Garden')
  assert.equal(birch.dir, 'Garden/Trees')
  assert.equal(birch.type, 'trees') // parent-folder derivation
  assert.deepEqual(birch.tags, ['shade'])
  assert.deepEqual(birch.fm, { companions: ['[[downy-birch]]'] })
  assert.equal(birch.size, 120)
  assert.equal(birch.wordCount, 8)
  assert.equal(birch.mtime, 1_700_000_000_000)
})

test('build: edge kinds, field, and per-link dedupe counts', () => {
  const graph = buildGraph(notes, { attachments })

  // 2 body wikilinks + 1 frontmatter link to the same note = 2 edges (kinds differ)
  const out = graph.edges.filter((e) => e.source === 'Garden/Trees/birch')
  assert.equal(out.length, 2)
  const wikilink = out.find((e) => e.kind === 'wikilink')!
  assert.equal(wikilink.count, 2) // deduped with count
  assert.equal(wikilink.target, 'Garden/Trees/downy-birch')
  const fmEdge = out.find((e) => e.kind === 'frontmatter')!
  assert.equal(fmEdge.field, 'companions')
  assert.equal(fmEdge.count, 1)

  const embed = graph.edges.find((e) => e.kind === 'embed')!
  assert.equal(embed.source, 'Journal/day-one')
  assert.equal(embed.target, '_attachments/pic.jpeg')
})

test('build: unresolved targets become ghosts; self-links drop', () => {
  const graph = buildGraph(notes, { attachments })

  const ghost = graph.nodes.find((n) => n.type === 'ghost')!
  assert.equal(ghost.id, 'ghost:paper-birch')
  assert.equal(ghost.title, 'paper-birch')
  assert.equal(ghost.unresolved, true)
  assert.equal(ghost.path, '')
  assert.equal(graph.stats.unresolvedLinks, 1)

  assert.ok(!graph.edges.some((e) => e.source === e.target))
})

test('build: attachment nodes appear lazily with the provided stats', () => {
  const graph = buildGraph(notes, { attachments })
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))

  const pic = byId.get('_attachments/pic.jpeg')!
  assert.equal(pic.type, 'attachment')
  assert.equal(pic.size, 9)
  assert.equal(pic.mtime, 5000)
  assert.equal(pic.ctime, 4000)
  assert.ok(!byId.has('_attachments/unused.png')) // unreferenced → no node
  assert.equal(graph.stats.attachments, 1)
})

test('build: degree numbers and stats', () => {
  const graph = buildGraph(notes, { attachments })
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))

  // downy gets 2 in (wikilink+frontmatter), 1 out (ghost)
  const downy = byId.get('Garden/Trees/downy-birch')!
  assert.equal(downy.inDegree, 2)
  assert.equal(downy.outDegree, 1)

  const orphan = byId.get('Journal/orphan')!
  assert.equal(orphan.inDegree + orphan.outDegree, 0)

  assert.equal(graph.stats.notes, 4)
  assert.equal(graph.stats.ghosts, 1)
  assert.equal(graph.stats.edges, graph.edges.length)
})

test('build: frontmatter type wins over the parent folder', () => {
  assert.equal(deriveType({ type: 'recipe' }, 'Garden/Trees'), 'recipe')
  assert.equal(deriveType({}, 'Garden/Trees'), 'trees')
  assert.equal(deriveType({}, ''), 'note')
  const graph = buildGraph([{ path: 'Notes/a.md', frontmatter: { type: 'idea' } }])
  const node = graph.nodes[0]
  assert.ok(node)
  assert.equal(node.type, 'idea')
})

test('build: paths with spaces keep their edges distinct', () => {
  // `a b → c` and `a → b c` share every character of a space-joined key.
  const graph = buildGraph([
    { path: 'a b.md', bodyLinks: [{ target: 'c' }] },
    { path: 'a.md', bodyLinks: [{ target: 'b c' }] },
    { path: 'c.md' },
    { path: 'b c.md' },
  ])
  const byId = new Map(graph.nodes.map((n) => [n.id, n]))

  assert.deepEqual(graph.edges.map((e) => `${e.source}->${e.target}`).sort(), ['a b->c', 'a->b c'])
  assert.ok(graph.edges.every((e) => e.count === 1))
  assert.equal(byId.get('a')!.outDegree, 1)
  assert.equal(byId.get('b c')!.inDegree, 1)
})

test('build: derived types never claim a reserved node kind', () => {
  // 'attachment' / 'ghost' / 'tag' discriminate the synthetic nodes; a real
  // note must not land on one via its folder or its frontmatter.
  assert.equal(deriveType({ type: 'attachment' }, 'Notes'), 'note')
  assert.equal(deriveType({ type: 'tag' }, 'Notes'), 'note')
  assert.equal(deriveType({}, 'Vault/Ghost'), 'note')

  const graph = buildGraph([{ path: 'Attachment/note.md' }, { path: 'Ghost/spooky.md' }])
  assert.equal(graph.stats.attachments, 0)
  assert.equal(graph.stats.ghosts, 0)
  assert.ok(graph.nodes.every((n) => n.type === 'note'))
})

test('build: an attachment does not merge into the note named after it', () => {
  const graph = buildGraph(
    [
      { path: 'Daily.md', bodyLinks: [{ target: 'scan.pdf', embed: true }] },
      { path: 'scan.pdf.md', bodyLinks: [{ target: 'scan.pdf', embed: true }] },
    ],
    { attachments: [{ path: 'scan.pdf', size: 1234 }] },
  )
  const note = graph.nodes.find((n) => n.path === 'scan.pdf.md')!
  const attachment = graph.nodes.find((n) => n.path === 'scan.pdf')
  assert.ok(attachment, 'the attachment gets its own node')
  assert.equal(attachment.type, 'attachment')
  assert.equal(attachment.size, 1234)
  assert.notEqual(attachment.id, note.id)
  assert.equal(graph.stats.attachments, 1)
  const embedsTo = (source: string) =>
    graph.edges.filter((e) => e.source === source && e.kind === 'embed').map((e) => e.target)
  assert.deepEqual(embedsTo('Daily'), [attachment.id])
  // The sidecar note embedding its own file is a real edge, not a self-link.
  assert.deepEqual(embedsTo(note.id), [attachment.id])
})

test('build: an ambiguous name resolves from the linking note', () => {
  const graph = buildGraph([
    { path: 'b/a.md' },
    { path: 'notes/a.md' },
    { path: 'notes/x.md', bodyLinks: [{ target: 'a' }] },
  ])
  assert.deepEqual(
    graph.edges.map((e) => [e.source, e.target]),
    [['notes/x', 'notes/a']],
  )
})

test('build: an attachment whose path is a note id gets its own node', () => {
  // Note `Garden/x.png.md` takes id `Garden/x.png`, the attachment's path.
  const graph = buildGraph(
    [
      { path: 'Garden/x.png.md' },
      {
        path: 'n.md',
        bodyLinks: [{ target: 'Garden/x.png', embed: true }, { target: 'Garden/x.png' }],
      },
    ],
    { attachments: [{ path: 'Garden/x.png', size: 7 }] },
  )

  const attachment = graph.nodes.find((n) => n.type === 'attachment')
  assert.ok(attachment, 'no attachment node was created')
  assert.equal(attachment.path, 'Garden/x.png')
  assert.equal(attachment.size, 7)
  assert.equal(graph.stats.attachments, 1)
  assert.equal(new Set(graph.nodes.map((n) => n.id)).size, graph.nodes.length)
  for (const edge of graph.edges.filter((e) => e.source === 'n')) {
    assert.equal(edge.target, attachment.id)
  }
  assert.equal(attachment.inDegree, 2)
  assert.equal(graph.nodes.find((n) => n.path === 'Garden/x.png.md')!.inDegree, 0)
})

test('build: a link to a note that shares its id with another note is not an attachment', () => {
  // `A.MD` and `A.md` both strip to id `A`; the later note holds the node.
  const graph = buildGraph([
    { path: 'A.MD' },
    { path: 'A.md' },
    { path: 'n.md', bodyLinks: [{ target: 'A' }] },
  ])

  assert.equal(graph.stats.attachments, 0)
  assert.ok(graph.nodes.every((n) => n.type !== 'attachment'))
  assert.deepEqual(
    graph.edges.map((e) => [e.source, e.target]),
    [['n', 'A']],
  )
})

test('build: two links to one attachment share one node', () => {
  const graph = buildGraph(
    [
      { path: 'a.md', bodyLinks: [{ target: 'x.png', embed: true }] },
      { path: 'b.md', bodyLinks: [{ target: 'x.png', embed: true }] },
    ],
    { attachments: [{ path: 'x.png' }] },
  )

  const attachments = graph.nodes.filter((n) => n.type === 'attachment')
  assert.equal(attachments.length, 1)
  assert.equal(attachments[0]!.id, 'x.png')
  assert.equal(attachments[0]!.inDegree, 2)
  assert.equal(graph.stats.attachments, 1)
})
