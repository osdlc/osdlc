/**
 * The package used the way a consumer uses it: through its name only. Each
 * export appears here at least once.
 */

import { describe, expect, test } from 'vitest'

import {
  ATTACHMENT_EXTENSIONS,
  bodyLinks,
  bodyLinksSpanned,
  bodyLinksSpannedWith,
  codeRanges,
  commentRanges,
  displayText,
  Fences,
  isSizeSpec,
  isVaultLinkUrl,
  linkDefinitions,
  mdLinkTarget,
  parseInner,
  parseInnerSelf,
  parseSize,
  parseTypedRef,
  percentDecode,
  scanBodyWith,
  splitAlias,
  stripCode,
  stripCodeWith,
  targetRange,
  type AbandonReason,
  type AbandonedLink,
  type BodyLink,
  type BodyLinkKind,
  type BodyScan,
  type CodeRules,
  type FenceLine,
  type LinkDefinition,
  type LinkKind,
  type RawLink,
  type ScanOptions,
  type Size,
  type TextRange,
  type TypedRef,
  type WikiLink,
} from '@osdlc/markdown-link'

describe('the README quick start', () => {
  test('finds the wikilink and skips the one in code', () => {
    const links: BodyLink[] = bodyLinksSpanned('See [[Note#h|alias]] and `[[not a link]]`')
    expect(links).toEqual([
      {
        kind: 'wikilink',
        raw: 'Note#h|alias',
        target: 'Note',
        heading: 'h',
        title: null,
        block: null,
        alias: 'alias',
        size: null,
        start: 4,
        end: 20,
      },
    ])
  })
})

describe('code', () => {
  test('stripCode blanks code and keeps the length', () => {
    const text = 'a `[[x]]` b'
    expect(stripCode(text)).toBe('a         b')
    expect(stripCode(text)).toHaveLength(text.length)
  })

  test('stripCodeWith takes the rules by name', () => {
    const rules: CodeRules = 'skill-export'
    expect(stripCodeWith('a `x` b', rules)).toBe('a     b')
  })

  test('Fences says which lines are fenced code, one line at a time', () => {
    const fences = new Fences('commonmark')
    const lines: FenceLine[] = ['text', '- ```', '  code', '  ```', 'text'].map((line) =>
      fences.line(line),
    )
    expect(lines).toEqual(['outside', 'marker', 'inside', 'marker', 'outside'])
    expect(fences.contentStart()).toBe(0)
  })

  test("Fences under 'none' finds no fence", () => {
    const fences = new Fences('none')
    expect(['```', 'code', '```'].map((line) => fences.line(line))).toEqual([
      'outside',
      'outside',
      'outside',
    ])
  })

  test('codeRanges says where the code is', () => {
    const text = 'a `x` b'
    const ranges: TextRange[] = codeRanges(text, 'commonmark')
    expect(ranges.map(({ start, end }) => text.slice(start, end))).toEqual(['`x`'])
  })

  test('commentRanges says where the HTML comments are', () => {
    const text = 'a <!-- x --> `<!-- y -->`'
    const ranges: TextRange[] = commentRanges(text, 'commonmark')
    expect(ranges.map(({ start, end }) => text.slice(start, end))).toEqual(['<!-- x -->'])
  })
})

describe('one link', () => {
  test('parseInner splits target, heading and alias', () => {
    const link: WikiLink | null = parseInner('Note#Heading|Alias', false)
    expect(link).toMatchObject({ target: 'Note', heading: 'Heading', alias: 'Alias' })
  })

  test('targetRange is where the target sits', () => {
    const inner = ' Note|Alias'
    const range: TextRange | null = targetRange(inner)
    expect(range).not.toBeNull()
    expect(inner.slice(range!.start, range!.end)).toBe('Note')
  })

  test('parseInnerSelf also reads a link to the note it is in', () => {
    expect(parseInner('#Heading', false)).toBeNull()
    expect(parseInnerSelf('#Heading', false)).toMatchObject({ target: '', heading: 'Heading' })
  })

  test('splitAlias keeps the destination as written', () => {
    expect(splitAlias('Note#h\\|Alias')).toEqual(['Note#h', 'Alias'])
  })

  test('parseSize reads the size of an embed', () => {
    const size: Size | null = parseSize('300x200')
    expect(size).toEqual({ width: 300, height: 200 })
    expect(isSizeSpec('300')).toBe(true)
    expect(isSizeSpec('a caption')).toBe(false)
  })
})

describe('markdown link URLs', () => {
  test('a relative note URL is a vault link and loses .md', () => {
    expect(isVaultLinkUrl('Notes/My%20Note.md')).toBe(true)
    expect(isVaultLinkUrl('https://example.com')).toBe(false)
    expect(mdLinkTarget('Notes/My%20Note.md')).toBe('Notes/My Note')
  })

  test('percentDecode decodes and keeps the extension', () => {
    expect(percentDecode('My%20Note.md')).toBe('My Note.md')
  })

  test('ATTACHMENT_EXTENSIONS lists image types', () => {
    expect(ATTACHMENT_EXTENSIONS).toContain('png')
  })
})

describe('a body', () => {
  test('bodyLinks is the scan without spans', () => {
    const kinds: BodyLinkKind[] = bodyLinksSpanned('![[img.png]] [x](Other.md)').map((l) => l.kind)
    expect(kinds).toEqual(['embed', 'markdown'])
    const raw: RawLink[] = bodyLinks('[[A]] ![[b.png]]')
    const kind: LinkKind | undefined = raw[1]?.kind
    expect(raw).toEqual([
      { target: 'A', kind: 'wikilink' },
      { target: 'b.png', kind: 'embed' },
    ])
    expect(kind).toBe('embed')
  })

  test('bodyLinksSpannedWith takes options', () => {
    const options: ScanOptions = { selfLinks: true, allMarkdownLinks: true }
    const body = '[[#Intro]] [config](app.yaml)'
    expect(bodyLinksSpanned(body)).toEqual([])
    expect(bodyLinksSpannedWith(body, options).map((l) => l.raw)).toEqual(['#Intro', 'app.yaml'])
  })

  test('scanBodyWith also reports the link syntax it gave up on', () => {
    const body = '[[Note]] and [[ |no target]]'
    const scan: BodyScan = scanBodyWith(body, {})
    const [abandoned]: AbandonedLink[] = scan.abandoned
    const reason: AbandonReason | undefined = abandoned?.reason
    expect(scan.links.map((l) => l.target)).toEqual(['Note'])
    expect(reason).toBe('empty-target')
    expect(body.slice(abandoned?.start, abandoned?.end)).toBe('[[ |no target]]')
  })
})

describe('link reference definitions', () => {
  test('linkDefinitions finds each one, and where its URL is', () => {
    const note = 'See [the plan][1].\n\n[1]: <Old plan.md> "Q3"\n'
    const found: LinkDefinition[] = linkDefinitions(note)
    expect(found).toEqual([
      {
        label: '1',
        raw: 'Old plan.md',
        title: 'Q3',
        url: { start: 26, end: 37 },
        start: 20,
        end: 43,
      },
    ])
    const { url } = found[0]!
    const moved = `${note.slice(0, url.start)}New plan.md${note.slice(url.end)}`
    expect(moved).toBe('See [the plan][1].\n\n[1]: <New plan.md> "Q3"\n')
  })
})

describe('display text and typed references', () => {
  test('displayText shows the alias, or the target', () => {
    expect(displayText('See [[Note|the note]] and ![[img.png|300]]')).toBe(
      'See the note and img.png',
    )
  })

  test('parseTypedRef reads a whole [[type/slug]] value', () => {
    const ref: TypedRef | null = parseTypedRef('[[task/fix-it|Fix it]]')
    expect(ref).toEqual({ kind: 'task', slug: 'fix-it', alias: 'Fix it' })
    expect(parseTypedRef('not a ref')).toBeNull()
  })
})
