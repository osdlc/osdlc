/**
 * The parse tree on its own: `parse()`, the frontmatter split, the read helpers that find
 * sections, blocks and source lines, `extractVaultRefs`, which finds `[[wikilinks]]` in text,
 * and the link-fragment selection. These need no contract, and they live in the `./core`
 * entry, which imports no Node module.
 */
import { describe, expect, test } from 'vitest'

import {
  atxHeading,
  blockById,
  blocksOfKind,
  codeBlockLines,
  extractVaultRefs,
  findSection,
  parse,
  rawTableRow,
  rawTableRows,
  sectionForLine,
  sectionSpans,
  sectionsAt,
  selectBlock,
  selectBlockRange,
  selectFragment,
  selectFragmentRange,
  selectHeading,
  selectHeadingPath,
  selectHeadingPathRange,
  selectHeadingRange,
  splitFrontmatter,
  tableRowLines,
  type AtxHeading,
  type BlockNode,
  type BodyRange,
  type BlockParagraph,
  type DocTree,
  type FrontmatterSplit,
  type LeafBlockNode,
  type ListItem,
  type ListMarker,
  type Mdast,
  type MicromarkExtension,
  type OtherBlockKind,
  type OtherBlockNode,
  type ParseOptions,
  type SectionNode,
  type SectionSpan,
  type SourcePos,
  type VaultRef,
} from '@osdlc/markdown-contract/core'

const source = [
  '---',
  'title: Build notes',
  'tags: [build, ci]',
  '---',
  '# Build notes',
  '',
  '## Commands',
  '',
  '| Command | Does |',
  '| ------- | ---- |',
  '| `pnpm build` | compiles |',
  '',
  '```sh',
  'pnpm test',
  '```',
  '',
  '## Notes',
  '',
  'Run the tests first.',
  '',
].join('\n')

describe('parse', () => {
  test('one parse gives frontmatter, sections and blocks with positions', () => {
    const tree: DocTree = parse(source)
    const mdast: Mdast = tree.mdast

    expect(tree.frontmatter?.data).toEqual({ title: 'Build notes', tags: ['build', 'ci'] })
    expect(tree.frontmatter?.lineForPath(['tags', 1])).toBe(3)
    expect(tree.root.name).toBe('Build notes')
    expect(tree.root.sections.map((s) => s.name)).toEqual(['Commands', 'Notes'])
    expect(mdast.type).toBe('root')

    const commands: SectionNode = tree.root.sections[0]!
    const kinds = commands.blocks.map((b: BlockNode) => b.kind)
    expect(kinds).toEqual(['table', 'code'])
  })

  test('micromark extensions change how the text is tokenized', () => {
    const noIndentedCode: MicromarkExtension = { disable: { null: ['codeIndented'] } }
    const options: ParseOptions = { extensions: [noIndentedCode] }
    const indented = '## Notes\n\n    not code\n'

    expect(parse(indented).root.sections[0]!.blocks[0]!.kind).toBe('code')
    expect(parse(indented, options).root.sections[0]!.blocks[0]!.kind).toBe('paragraph')
  })

  test('every top-level node but a heading is a block; a leaf names only the leaf kinds', () => {
    const tree = parse('## Risks\n\n<!-- todo -->\n\n> None\n')
    const kinds = tree.root.sections[0]?.blocks.map((b) => b.kind)
    expect(kinds).toEqual(['html', 'quote'])

    const notes = parse(
      '## Notes\n\n<!-- draft -->\n\n> None yet.\n\n---\n\n[spec]: https://example.com\n\n- one\n',
    ).root.sections[0]!
    const others = notes.blocks.filter((b): b is OtherBlockNode => b.kind !== 'list')
    const otherKinds: OtherBlockKind[] = others.map((b) => b.kind)
    expect(otherKinds).toEqual(['html', 'quote', 'thematicBreak', 'definition'])
    expect(others[1]).toMatchObject({ kind: 'quote', text: 'None yet.' })

    // A quote keeps each paragraph with its line, so a finding lands on the right one.
    const quote = parse('## Q\n\n> One.\n>\n> Two.\n').root.sections[0]!.blocks[0]!
    const paragraphs: BlockParagraph[] = quote.kind === 'quote' ? quote.paragraphs : []
    expect(paragraphs).toEqual([
      { line: 3, text: 'One.' },
      { line: 5, text: 'Two.' },
    ])

    // A `list()` leaf without an anchor checks the first block of a leaf kind: the list.
    const leafKinds: string[] = ['table', 'list', 'code', 'paragraph']
    const leaves = notes.blocks.filter((b): b is LeafBlockNode => leafKinds.includes(b.kind))
    expect(leaves.map((b) => b.kind)).toEqual(['list'])
  })

  test('a list keeps its marker, and each item its source and nested items', () => {
    const tree = parse('## Log\n\n+ **2026-12-02**: shipped\n  + nested\n')
    const [list] = blocksOfKind(tree.root, 'list', { recursive: true })
    const marker = list?.marker
    const item = list?.items[0]
    const text = item?.text
    const raw = item?.raw
    const nested = item?.items.map((i) => i.raw)

    const lines = tree.source.split('\n')
    const [span] = sectionSpans(tree.root, lines.length)
    const sectionSource = span && lines.slice(span.start - 1, span.end).join('\n')

    expect(marker satisfies ListMarker | undefined).toBe('+')
    expect([text, raw, nested]).toEqual([
      '2026-12-02: shipped',
      '**2026-12-02**: shipped\n+ nested',
      ['nested'],
    ])
    expect(sectionSource).toBe('\n+ **2026-12-02**: shipped\n  + nested\n')

    const multi: ListItem | undefined = parse(
      '## W\n\n- one\n\n  *two*\n',
    ).root.sections[0]?.blocks.flatMap((b) => (b.kind === 'list' ? b.items : []))[0]
    expect([multi?.text, multi?.raw]).toEqual(['one two', 'one\n\n*two*'])
  })

  test('splitFrontmatter splits the text without parsing it', () => {
    const split: FrontmatterSplit = splitFrontmatter(source)
    expect(split.raw).toBe('title: Build notes\ntags: [build, ci]')
    expect(split.body.startsWith('# Build notes')).toBe(true)
  })
})

describe('read helpers', () => {
  const tree = parse(source)
  const root = tree.root

  test('find sections by name, depth and line', () => {
    expect(findSection(root, 'notes', { ci: true })?.name).toBe('Notes')
    expect(sectionsAt(root, 2)).toHaveLength(2)
    expect(sectionForLine(root, 14)?.name).toBe('Commands')

    const spans: SectionSpan[] = sectionSpans(root, tree.source.split('\n').length)
    expect(spans.map((s) => [s.section.name, s.start, s.end])).toEqual([
      ['Commands', 8, 16],
      ['Notes', 18, 20],
    ])
  })

  test('find blocks and the lines they cover', () => {
    const [table] = blocksOfKind(root.sections[0]!, 'table')
    const pos: SourcePos = table!.pos
    expect(pos.line).toBe(9)
    expect([...tableRowLines(root)]).toEqual([9, 11])
    expect([...codeBlockLines(tree)]).toEqual([13, 14, 15])
  })

  test('find the block bound to a ^id', () => {
    const anchored = parse('## Plan\n\nShip it on Friday. ^ship\n')
    expect(blockById(anchored.root, 'ship')?.kind).toBe('paragraph')
    expect(blockById(anchored.root, 'missing')).toBeUndefined()
  })

  test('read a table row from the source, with its inline code kept', () => {
    const [table] = blocksOfKind(root.sections[0]!, 'table')
    expect(table!.rows[0]).toEqual(['pnpm build', 'compiles'])
    expect(rawTableRow(table!, source, 0)).toEqual(['`pnpm build`', 'compiles'])
    expect(rawTableRows(table!, source)).toEqual({
      header: ['Command', 'Does'],
      rows: [['`pnpm build`', 'compiles']],
    })
  })
})

describe('selecting part of a note', () => {
  test('a link fragment selects a heading section, a heading path or a block', () => {
    const note = '---\ntitle: x\n---\n# Guide\n\n## Setup\n\nInstall it. ^install\n\n## Use\n'
    const { body } = parse(note)

    const setup = selectHeadingPath(body, ['Guide', 'Setup']) // '## Setup\n\nInstall it. ^install'
    const install = selectFragment(body, '^install') // 'Install it.'
    const range = selectHeadingRange(body, 'Setup') // UTF-16 offsets into `body`
    const heading = atxHeading('## Learn C#') // { depth: 2, text: 'Learn C#' }

    expect([setup, install]).toEqual(['## Setup\n\nInstall it. ^install', 'Install it.'])
    expect(range && body.slice(range.start, range.end)).toBe(setup)
    expect(heading).toEqual({ depth: 2, text: 'Learn C#' })
  })

  test('each selection also comes as a range of the body', () => {
    const body = '## A\r\n\r\nalpha ^id\r\n'
    const block: BodyRange | undefined = selectBlockRange(body, 'id')
    expect(block && body.slice(block.start, block.end)).toBe('alpha')
    expect(selectBlock(body, 'id')).toBe('alpha')
    expect(selectHeading(body, 'A')).toBe('## A\n\nalpha ^id')
    expect(selectHeadingPathRange(body, ['A'])).toEqual(selectFragmentRange(body, 'A'))
    expect(selectFragment(body)).toBe('## A\n\nalpha ^id')
    const none: AtxHeading | undefined = atxHeading('#hashtag')
    expect(none).toBeUndefined()
  })
})

describe('wikilinks', () => {
  test('parse leaves [[wikilinks]] as text, and extractVaultRefs finds them', () => {
    const tree = parse(
      '## Related\n\nSee [[Build notes#^commands|the commands]] and ![[Diagram]].\n',
    )
    const paragraph = tree.root.sections[0]!.blocks[0]!
    if (paragraph.kind !== 'paragraph') throw new Error('expected a paragraph')

    const refs: VaultRef[] = extractVaultRefs(paragraph.text)
    expect(refs).toEqual([
      {
        kind: 'wikilink',
        target: 'Build notes',
        alias: 'the commands',
        fragment: '^commands',
        raw: '[[Build notes#^commands|the commands]]',
      },
      { kind: 'transclusion', target: 'Diagram', raw: '![[Diagram]]' },
    ])
  })
})
