/**
 * Peer test for the text-constraint builders.
 *
 * `requires` / `forbids` build a `Rule` over the text of the bound section and its subsections.
 * `textRule` builds a whole-document `DocRule`. Each uses the matcher in `text-match.ts` and
 * emits `text/*` findings. The first cases are meant to read as documentation: a section
 * `requires` pass and fail, and a document `forbids` pass and fail (unit versions of fixtures
 * 22 and 23). Later cases cover counts, regex, normalize/ignoreCase, passing note and level
 * through, the generated per-entry id, and the check on the `requires` absence form.
 */
import { describe, expect, it } from 'vitest'

import { contract, section, sections } from '../../src/index.js'
import { ContractBuildError } from '../../src/core/grammar.js'
import { parse } from '../../src/core/projection.js'
import { defaultRegistry, makeCtx } from '../../src/core/registry.js'
import { forbids, requires, textRule } from '../../src/core/text-constraints.js'
import type { BlockNode, Ctx, SectionNode } from '../../src/core/types.js'

const ctx: Ctx = makeCtx('fixture.md', defaultRegistry())

/** A heading-direct paragraph block at a given source line. */
function para(line: number, text: string): BlockNode {
  return { kind: 'paragraph', text, pos: { line, col: 1 }, inlineSpans: () => [] }
}

/** A heading-direct unordered list block. */
function listBlock(
  line: number,
  items: { text: string; pos: { line: number; col: number } }[],
): BlockNode {
  return {
    kind: 'list',
    ordered: false,
    marker: '-',
    pos: { line, col: 1 },
    items: items.map((i) => ({ ...i, raw: i.text, items: [] })),
  }
}

/** A minimal projected `SectionNode` for direct-run unit cases. */
function sectionNode(
  name: string,
  line: number,
  blocks: BlockNode[],
  sub: SectionNode[] = [],
): SectionNode {
  return { name, depth: 2, pos: { line, col: 1 }, sections: sub, blocks, anchors: [] }
}

// ── Examples: section `requires`, document `forbids` ─────────────────────────────────────

describe('requires — a section must CONTAIN a phrase', () => {
  const c = contract({
    body: sections({ order: 'recognized-relative', allowUnknown: true }, [
      section('Summary', { rules: [requires([{ pattern: 'outcome' }])] }),
    ]),
  })

  it('passes when the phrase is present in the section', () => {
    const { findings } = c.validate('## Summary\n\nThe chosen outcome is X.\n', { path: 'd.md' })
    expect(findings).toEqual([])
  })

  it('fails at the heading, with a synthesized per-entry id, when the phrase is absent', () => {
    const { findings } = c.validate('## Summary\n\nThe chosen direction is X.\n', { path: 'd.md' })
    expect(findings).toEqual([
      {
        id: 'text/requires/summary/1tc7itx',
        level: 'error',
        path: 'd.md',
        message: 'required phrase "outcome" not found in Summary',
        pos: { line: 1, col: 1 },
      },
    ])
  })
})

describe('textRule — a document must NOT contain a phrase (forbids)', () => {
  const c = contract({
    body: sections({ order: 'recognized-relative', allowUnknown: true }, [section('Summary')]),
    rules: [textRule({ forbids: [{ pattern: 'TODO' }] })],
  })

  it('passes when the phrase appears nowhere', () => {
    const { findings } = c.validate('## Summary\n\nAll steps are complete.\n', { path: 'd.md' })
    expect(findings).toEqual([])
  })

  it('fails at the offending line when the phrase appears', () => {
    const { findings } = c.validate('## Summary\n\nThere is a TODO left here.\n', { path: 'd.md' })
    expect(findings).toHaveLength(1)
    const f = findings[0]!
    expect(f.id).toBe('text/forbids/doc/mf4oln')
    expect(f.level).toBe('error')
    expect(f.message).toBe('forbidden phrase "TODO" present')
    // The whole-document scope builds its text from `tree.root` with real source lines, so the
    // finding is on the offending line (line 3).
    expect(f.pos?.line).toBe(3)
  })
})

// ── forbids on a section reports the real source line ─────────────────────────────

describe('forbids — a section must NOT contain a phrase, reported at the source line', () => {
  it('emits one text/forbids per hit at the offending line', () => {
    const node = sectionNode('Notes', 1, [para(3, 'ok'), para(5, 'a TODO and another TODO')])
    const out = forbids([{ pattern: 'TODO' }]).run(node, ctx)
    expect(out).toHaveLength(2)
    expect(out.every((f) => f.id === 'text/forbids/notes/mf4oln')).toBe(true)
    expect(out.map((f) => f.pos?.line)).toEqual([5, 5])
    expect(out[0]!.message).toBe('forbidden phrase "TODO" present')
  })

  it('reports the line only, not a column of the rebuilt scope text', () => {
    // The scope text holds the item text without its `- ` marker, so a column in it would be 2
    // short of the source column.
    const c = contract({
      body: sections({}, [section('S', { rules: [forbids([{ pattern: 'TODO' }])] })]),
    })
    const { findings } = c.validate('## S\n\n- has TODO here\n', { path: 'd.md' })
    expect(findings).toHaveLength(1)
    expect(findings[0]!.pos).toEqual({ line: 3 })
  })

  it('emits nothing when the phrase is absent', () => {
    const node = sectionNode('Notes', 1, [para(3, 'all clear')])
    expect(forbids([{ pattern: 'TODO' }]).run(node, ctx)).toEqual([])
  })

  it('reports a hit in code on its own line, after a fence or in indented code', () => {
    const lines = (source: string): (number | undefined)[] => {
      const node = parse(source).root.sections[0]!
      return forbids([{ pattern: 'TODO' }])
        .run(node, ctx)
        .map((f) => f.pos?.line)
    }
    expect(lines('## Notes\n\n```sh\nok\nTODO\n```\n')).toEqual([5])
    expect(lines('## Notes\n\n~~~\nTODO\n~~~\n')).toEqual([4])
    expect(lines('## Notes\n\n    ok\n    TODO\n')).toEqual([4])
  })

  it('reports a hit on its real line where the text has fewer line breaks than the source', () => {
    const lines = (source: string): (number | undefined)[] => {
      const node = parse(`## Notes\n\n${source}`).root.sections[0]!
      return forbids([{ pattern: 'TODO' }])
        .run(node, ctx)
        .map((f) => f.pos?.line)
    }
    expect(lines('a  \nTODO\nTODO\n')).toEqual([4, 5])
    expect(lines('a\\\n**b\nTODO** `TODO`\n')).toEqual([5, 5])
    expect(lines('![i](u)\nTODO\n')).toEqual([4])
    expect(lines("[a](u\n'title') TODO\nTODO\n")).toEqual([4, 5])
    expect(lines('- a\n\n  TODO\n')).toEqual([5])
    expect(lines('-\n  TODO\n')).toEqual([4])
    expect(lines('- [ ]\n  TODO\n')).toEqual([4])
    expect(lines('> a  \n> TODO ^id\n')).toEqual([4])
    expect(lines('> - [ ]\n>   TODO\n')).toEqual([4])
    expect(lines('a\\\r\nTODO\r\nTODO\r\n')).toEqual([4, 5])
    expect(lines('- a\n\n  TODO\n- TODO\n')).toEqual([5, 6])
  })

  it('reports a hit after a line break written as a character reference on its real line', () => {
    const lines = (source: string): (number | undefined)[] =>
      forbids([{ pattern: 'TODO' }])
        .run(parse(`## Notes\n\n${source}`).root.sections[0]!, ctx)
        .map((f) => f.pos?.line)
    expect(lines('&#10;TODO\nTODO\n\na&#x0A;b\nTODO\nc TODO&NewLine;TODO\n')).toEqual([
      3, 4, 7, 8, 8,
    ])
    expect(lines('\\&#10;TODO&#10;\nTODO\n')).toEqual([3, 4])
    // Text, not character references: another case, and too many digits.
    expect(lines('&newline;&#00000010; a\nTODO\n&#10; TODO\n')).toEqual([4, 5])
    // The second item is placed on a line that the first one's text reaches into.
    expect(lines('- a&#10;b\n- TODO\n')).toEqual([4])
  })

  it('reports a hit in a footnote definition on its real line', () => {
    const { findings } = contract({
      body: sections({ allowUnknown: true }, []),
      rules: [textRule({ forbids: [{ pattern: 'TODO' }] })],
    }).validate('a[^1]\n\n[^1]: b  \n    TODO\n', { path: 'd.md' })
    expect(findings.map((f) => f.pos?.line)).toEqual([4])
  })

  it('reports the line of the scope text for a block changed after parsing', () => {
    const node = parse('## Notes\n\na  \nb  \nc\n').root.sections[0]!
    const block = node.blocks[0] as Extract<BlockNode, { kind: 'paragraph' }>
    block.text = 'longer text TODO'
    const hits = forbids([{ pattern: 'TODO' }]).run(node, ctx)
    expect(hits.map((f) => f.pos?.line)).toEqual([3])
  })

  it('places many hits in one long paragraph without reading it again for each', () => {
    const node = parse(`## Notes\n\n${'TODO *a*  \n'.repeat(8000)}`).root.sections[0]!
    const start = performance.now()
    const hits = forbids([{ pattern: 'TODO' }]).run(node, ctx)
    expect(performance.now() - start).toBeLessThan(2000)
    expect([hits.length, hits[7999]?.pos?.line]).toEqual([8000, 8002])
  })

  it('reads a text with very many line breaks written as references', () => {
    const start = performance.now()
    const node = parse(`## Notes\n\n${'&#10;'.repeat(150000)}TODO\n`).root.sections[0]!
    expect(performance.now() - start).toBeLessThan(10000)
    const hits = forbids([{ pattern: 'TODO' }]).run(node, ctx)
    expect(hits.map((f) => f.pos?.line)).toEqual([3])
  })

  it('reads a quote, each paragraph on its own line', () => {
    const node = parse('## Notes\n\n> ok\n> TODO\n>\n> - TODO\n').root.sections[0]!
    const hits = forbids([{ pattern: 'TODO' }]).run(node, ctx)
    expect(hits.map((f) => f.pos?.line)).toEqual([4, 6])
  })

  it('leaves out a footnote definition, which only a document-wide rule reads', () => {
    const tree = parse('## Notes\n\nSee[^1].\n\n[^1]: ok\n\n    TODO\n')
    const rule = [{ pattern: 'TODO' }]
    expect(forbids(rule).run(tree.root.sections[0]!, ctx)).toEqual([])
    expect(requires(rule).run(tree.root.sections[0]!, ctx)).toHaveLength(1)
    const docWide = contract({
      body: sections({ allowUnknown: true }, []),
      rules: [textRule({ forbids: rule })],
    })
    const { findings } = docWide.validate(tree.source, { path: 'd.md' })
    expect(findings.map((f) => f.pos?.line)).toEqual([7])
  })

  it('does not read HTML, thematic breaks or link reference definitions', () => {
    const node = parse('## Notes\n\n<!-- TODO -->\n\n---\n\n[TODO]: https://example.com/TODO\n')
      .root.sections[0]!
    expect(node.blocks.map((b) => b.kind)).toEqual(['html', 'thematicBreak', 'definition'])
    expect(forbids([{ pattern: 'TODO' }]).run(node, ctx)).toEqual([])
  })

  it('places each paragraph of a quote built by hand on its own line', () => {
    const quote: BlockNode = {
      kind: 'quote',
      text: 'ok a TODO',
      paragraphs: [
        { line: 4, text: 'ok' },
        { line: 6, text: 'a TODO' },
      ],
      pos: { line: 4 },
    }
    const hits = forbids([{ pattern: 'TODO' }]).run(sectionNode('Notes', 1, [quote]), ctx)
    expect(hits.map((f) => f.pos?.line)).toEqual([6])
  })
})

// ── counts, regex, normalize, ignoreCase, note, level ────────────────────────────────

describe('count bounds', () => {
  it('a below-min count is a text/count finding at the heading', () => {
    const node = sectionNode('Summary', 1, [para(3, 'na once')])
    const out = requires([{ pattern: 'na', min: 2 }]).run(node, ctx)
    expect(out).toHaveLength(1)
    expect(out[0]!.id).toBe('text/count/summary/1jqz098')
    expect(out[0]!.message).toBe('"na" found 1 times, expected at least 2')
    expect(out[0]!.pos?.line).toBe(1)
  })

  it('a satisfied minimum emits nothing — DONE markers counted across list items', () => {
    const node = sectionNode('Checklist', 1, [
      listBlock(3, [
        { text: 'Step one DONE', pos: { line: 3, col: 3 } },
        { text: 'Step two DONE', pos: { line: 4, col: 3 } },
      ]),
    ])
    expect(requires([{ pattern: 'DONE', min: 2 }]).run(node, ctx)).toEqual([])
  })
})

describe('regex / normalize / ignoreCase', () => {
  it('a regex entry expresses an OR-of-literals', () => {
    const present = sectionNode('Failure modes', 1, [para(3, 'emits LEASE-CONFLICT ref=abc')])
    const absent = sectionNode('Failure modes', 1, [para(3, 'just a generic warning')])
    const spec = { regex: 'LEASE-(CONFLICT|MISSING) ref=' }
    expect(requires([spec]).run(present, ctx)).toEqual([])
    expect(requires([spec]).run(absent, ctx)).toHaveLength(1)
  })

  it('normalize (default) tolerates a phrase wrapped across a soft line break', () => {
    const wrapped = sectionNode('Summary', 1, [para(3, 'the widget\nprotocol here')])
    expect(requires([{ pattern: 'widget protocol' }]).run(wrapped, ctx)).toEqual([])
    expect(
      requires([{ pattern: 'widget protocol', normalize: false }]).run(wrapped, ctx),
    ).toHaveLength(1)
  })

  it('ignoreCase folds case', () => {
    const node = sectionNode('Summary', 1, [para(3, 'the WIDGET')])
    expect(requires([{ pattern: 'widget', ignoreCase: true }]).run(node, ctx)).toEqual([])
    expect(requires([{ pattern: 'widget' }]).run(node, ctx)).toHaveLength(1)
  })
})

describe('note and level flow onto the finding', () => {
  it("appends the note and rides the spec's level", () => {
    const node = sectionNode('Summary', 1, [para(3, 'no mention')])
    const out = requires([
      { pattern: 'outcome', note: 'name the decision outcome', level: 'warn' },
    ]).run(node, ctx)
    expect(out[0]!.level).toBe('warn')
    expect(out[0]!.message).toBe(
      'required phrase "outcome" not found in Summary — name the decision outcome',
    )
  })
})

// ── stable per-entry id; distinct entries are distinct findings ───────────────────────

describe('per-entry id', () => {
  it('two distinct requirements on one section are two distinct findings', () => {
    const node = sectionNode('Summary', 1, [para(3, 'neither token here')])
    const out = requires([{ pattern: 'alpha' }, { pattern: 'beta' }]).run(node, ctx)
    expect(out.map((f) => f.id)).toEqual([
      'text/requires/summary/1nxahr1',
      'text/requires/summary/wfa6k9',
    ])
  })

  it('an explicit id on the spec pins the finding id', () => {
    const node = sectionNode('Summary', 1, [para(3, 'nope')])
    const out = requires([{ pattern: 'outcome', id: 'decision/names-outcome' }]).run(node, ctx)
    expect(out[0]!.id).toBe('decision/names-outcome')
  })
})

// ── `requires` rejects the absence form, which is `forbids` ────────────────────────────

describe('requires purity', () => {
  it('rejects max:0 at construction (use forbids)', () => {
    expect(() => requires([{ pattern: 'x', max: 0 }])).toThrow(ContractBuildError)
    expect(() => requires([{ pattern: 'x', max: 0 }])).toThrow(/absence/)
  })

  it('rejects max < min at construction', () => {
    expect(() => requires([{ pattern: 'x', min: 2, max: 1 }])).toThrow(ContractBuildError)
  })

  it("rejects an absence-form entry in textRule's requires arm", () => {
    expect(() => textRule({ requires: [{ pattern: 'x', max: 0 }] })).toThrow(ContractBuildError)
  })

  it('forbids IS the absence form — max:0 is fine', () => {
    expect(() => forbids([{ pattern: 'x', max: 0 }])).not.toThrow()
    expect(() => forbids([{ pattern: 'x' }])).not.toThrow()
  })

  it('names a regex needle as /source/ in the absence-form error', () => {
    expect(() => requires([{ regex: 'foo|bar', max: 0 }])).toThrow(/\/foo\|bar\//)
  })

  it('rejects a forbids entry with a negative max, in forbids and in textRule', () => {
    expect(() => forbids([{ pattern: 'x', max: -1 }])).toThrow(ContractBuildError)
    expect(() => textRule({ forbids: [{ pattern: 'x', max: -1 }] })).toThrow(ContractBuildError)
  })
})

// ── scope text spans every block kind (code + table cells are searched too) ───────────────

describe('scope text is reconstructed from every block kind', () => {
  const doc = [
    '## Notes', // 1
    '', // 2
    '```txt', // 3
    'findme in code', // 4
    '```', // 5
    '', // 6
    '| Header |', // 7
    '| ------ |', // 8
    '| tablecell |', // 9
  ].join('\n')
  const notes = parse(doc).root.sections[0]!

  it('a required phrase living only in a fenced code block is found', () => {
    expect(requires([{ pattern: 'findme in code' }]).run(notes, ctx)).toEqual([])
  })

  it('a required phrase living only in a table cell is found', () => {
    expect(requires([{ pattern: 'tablecell' }]).run(notes, ctx)).toEqual([])
  })
})

// ── document-level requires miss has no position ──────────────────────────────────────────

describe('textRule requires — a document-level miss has no position', () => {
  it("a missing required phrase reports document-level (no pos), scope 'document'", () => {
    const c = contract({
      body: sections({ order: 'recognized-relative', allowUnknown: true }, [section('Summary')]),
      rules: [textRule({ requires: [{ pattern: 'tool task close' }] })],
    })
    const { findings } = c.validate('## Summary\n\nunrelated prose.\n', { path: 'd.md' })
    expect(findings).toHaveLength(1)
    const f = findings[0]!
    expect(f.id).toBe('text/requires/doc/19gxot0')
    expect(f.message).toBe('required phrase "tool task close" not found in document')
    expect(f.pos).toBeUndefined()
  })
})
