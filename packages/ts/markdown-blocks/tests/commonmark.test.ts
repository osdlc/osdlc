/**
 * Checks `classifyLines` against a second CommonMark parser, micromark (through
 * `mdast-util-from-markdown`), on every example of the CommonMark spec. The
 * syntax tree's positions give each line's leaf block and the block quotes and
 * list items around it; the classifier must give the same.
 *
 * The suite's `commonmark` section holds the block-structure examples with
 * this package's answers. This test is how those answers are known to be
 * CommonMark's, and it covers the inline sections' examples too, since their
 * lines have block structure as well.
 */
import { fromMarkdown } from 'mdast-util-from-markdown'
import { describe, expect, test } from 'vitest'

import { classifyLines } from '../src/index.ts'
import { splitLines } from '../src/split.ts'
import { specExamples } from './spec.ts'

interface Node {
  type: string
  position?: {
    start: { line: number; column: number; offset?: number }
    end: { line: number; column: number; offset?: number }
  }
  children?: Node[]
}

interface Expected {
  kind: string
  /** The kind and start line of each container, or `null` for a blank line, whose containers are not compared. */
  containers: string[] | null
}

/** Whether the code block at `offset` opens with a fence. */
function isFenced(source: string, offset: number): boolean {
  return /^ {0,3}(`{3,}|~{3,})/.test(source.slice(offset))
}

/** Each line's kind and containers as the syntax tree has them. */
function fromTree(source: string): Expected[] {
  const tree = fromMarkdown(source) as Node
  const spans = splitLines(source)
  const out: Expected[] = spans.map(() => ({ kind: 'blank', containers: null }))
  const set = (line: number, kind: string, containers: string[]) => {
    // A node that runs to the end of the source ends on the line after the last one.
    if (line >= spans.length) return
    // A setext heading's position takes in the definitions before its text.
    if (out[line]!.kind === 'link-reference-definition') return
    out[line] = { kind, containers }
  }
  const blankLine = (line: number) =>
    line < spans.length && /^[ \t]*$/.test(source.slice(spans[line]!.start, spans[line]!.end))
  const walk = (node: Node, containers: string[]) => {
    const pos = node.position
    if (pos === undefined) return
    const first = pos.start.line - 1
    // A node that ends with its line ending ends at the start of the next line.
    const last = pos.end.line - 1 - (pos.end.column === 1 && pos.end.line > pos.start.line ? 1 : 0)
    switch (node.type) {
      case 'blockquote':
      case 'listItem': {
        const label = `${node.type === 'blockquote' ? 'block-quote' : 'list-item'}@${first}`
        for (const child of node.children ?? []) walk(child, [...containers, label])
        return
      }
      case 'paragraph':
        for (let l = first; l <= last; l++) set(l, 'paragraph', containers)
        return
      case 'heading':
        if (first === last) {
          set(first, 'atx-heading', containers)
        } else {
          for (let l = first; l < last; l++) set(l, 'setext-heading', containers)
          set(last, 'setext-underline', containers)
        }
        return
      case 'thematicBreak':
        set(first, 'thematic-break', containers)
        return
      case 'html':
        for (let l = first; l <= last; l++) set(l, 'html', containers)
        return
      case 'definition':
        for (let l = first; l <= last; l++) set(l, 'link-reference-definition', containers)
        return
      case 'code': {
        if (!isFenced(source, pos.start.offset!)) {
          // Blank lines around indented code are not part of it.
          let from = first
          let to = Math.min(last, spans.length - 1)
          while (from <= to && blankLine(from)) from++
          while (to >= from && blankLine(to)) to--
          for (let l = from; l <= to; l++) set(l, 'indented-code', containers)
          return
        }
        const fence = /^ {0,3}(`{3,}|~{3,})/.exec(source.slice(pos.start.offset!))![1]!
        set(first, 'code-fence', containers)
        for (let l = first + 1; l <= last; l++) set(l, 'fenced-code', containers)
        // A closing fence: the fence character, at least as many, at the node's end.
        if (last >= spans.length) return
        const lastText = source.slice(spans[last]!.start, pos.end.offset!).trimEnd()
        const close = /(`{3,}|~{3,})$/.exec(lastText)?.[1]
        // The lines between the fences are the code's value, so a closed fence
        // has one line more than its value. An empty value is zero lines or one.
        const value = (node as { value?: string }).value ?? ''
        const valueLines = value === '' ? [0, 1] : [value.split('\n').length]
        if (
          last > first &&
          valueLines.includes(last - first - 1) &&
          close !== undefined &&
          close[0] === fence[0] &&
          close.length >= fence.length &&
          /^[ \t>]*$/.test(lastText.slice(0, lastText.length - close.length))
        ) {
          set(last, 'code-fence', containers)
        }
        return
      }
      default:
        for (const child of node.children ?? []) walk(child, containers)
    }
  }
  walk(tree, [])
  return out
}

function fromClassifier(source: string): Expected[] {
  return classifyLines(source, { tables: false, frontmatter: false }).map((l) => ({
    kind: l.kind,
    containers: l.kind === 'blank' ? null : l.containers.map((c) => `${c.kind}@${c.line}`),
  }))
}

describe('every CommonMark spec example', () => {
  for (const example of specExamples()) {
    test(`example ${example.number} (${example.section})`, () => {
      expect(fromClassifier(example.markdown)).toEqual(fromTree(example.markdown))
    })
  }
})
