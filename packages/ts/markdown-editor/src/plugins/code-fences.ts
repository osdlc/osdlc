/**
 * Fenced code blocks: background line chrome and a language label widget.
 * Owns the block.code fence toggle.
 */

import type { ChangeSpec, EditorState, Line, StateCommand } from '@codemirror/state'
import { WidgetType } from '@codemirror/view'
import { changeByRangeCommand, selectionEnd } from '../commands.ts'
import type { EditorCommand } from '../commands/catalogue.ts'
import { defineEditorPlugin } from '../plugin.ts'
import { enclosing } from '../tree.ts'

/** A backtick fence longer than every backtick run in `lines`, so none can close it. */
function fenceFor(state: EditorState, lines: readonly Line[]): string {
  const text = state.sliceDoc(lines[0]!.from, lines.at(-1)!.to)
  const longest = Math.max(2, ...(text.match(/`{3,}/g) ?? []).map((run) => run.length))
  return '`'.repeat(longest + 1)
}

/**
 * Toggle a ``` fence around the selected lines. Inside a FencedCode, the
 * fence's marker lines are removed (the body stays); otherwise fence lines
 * are inserted above and below the selection, with more backticks when the
 * selection holds a fence itself.
 */
export const toggleCodeFence: StateCommand = changeByRangeCommand((state, range, lines) => {
  const fence = enclosing(state, range.from, selectionEnd(state, range), 'FencedCode')
  if (!fence) {
    const ticks = fenceFor(state, lines)
    // `state.lineBreak`, not '\n' — see `toggleCallout` in callouts.ts.
    return [
      { from: lines[0]!.from, insert: `${ticks}${state.lineBreak}` },
      { from: lines.at(-1)!.to, insert: `${state.lineBreak}${ticks}` },
    ]
  }
  const firstLine = state.doc.lineAt(fence.from)
  const marks = fence.getChildren('CodeMark')
  const closeMark = marks.length >= 2 ? marks[marks.length - 1] : null
  const closeLine =
    closeMark && state.doc.lineAt(closeMark.from).number !== firstLine.number
      ? state.doc.lineAt(closeMark.from)
      : null
  // A fence that opens a list item (`- ```js`) shares its line with the
  // container's marker: keep that prefix and cut only from the fence on.
  const inContainer = /\S/.test(state.sliceDoc(firstLine.from, fence.from))
  if (closeLine && closeLine.number === firstLine.number + 1) {
    // No body between the markers: the two lines are one contiguous span.
    if (inContainer) return [{ from: fence.from, to: closeLine.to }]
    const to = closeLine.to < state.doc.length ? closeLine.to + 1 : closeLine.to
    return [{ from: firstLine.from, to }]
  }
  const specs: ChangeSpec[] = []
  if (inContainer) {
    // Join the first body line onto the kept prefix, past its own container
    // prefix (the CodeText there starts after it).
    const body = fence.getChild('CodeText')
    const joins = body && state.doc.lineAt(body.from).number === firstLine.number + 1
    specs.push({ from: fence.from, to: joins ? body.from : firstLine.to })
  } else {
    specs.push({ from: firstLine.from, to: Math.min(firstLine.to + 1, state.doc.length) })
  }
  if (closeLine) {
    specs.push(
      closeLine.to < state.doc.length
        ? { from: closeLine.from, to: closeLine.to + 1 }
        : { from: closeLine.from - 1, to: closeLine.to },
    )
  }
  return specs
})

const blockCode: EditorCommand = {
  id: 'block.code',
  label: 'Code block',
  icon: 'i-lucide-square-code',
  group: 'block',
  scope: 'block',
  run: toggleCodeFence,
  isActive: (state) => {
    const { main } = state.selection
    return enclosing(state, main.from, selectionEnd(state, main), 'FencedCode') !== null
  },
  slash: { keywords: ['fence', 'codeblock', 'pre'], detail: '``` code block' },
}

/** Language label shown at the end of a fenced code block's first line. */
export class CodeLangWidget extends WidgetType {
  constructor(readonly lang: string) {
    super()
  }

  override eq(other: CodeLangWidget): boolean {
    return other.lang === this.lang
  }

  override toDOM(): HTMLElement {
    const label = document.createElement('span')
    label.className = 'cm-codeblock-lang'
    label.textContent = this.lang
    return label
  }
}

export const codeFencesPlugin = defineEditorPlugin({
  id: 'core.code-fences',
  commands: [blockCode],
  inline: {
    FencedCode: (ref, cx) => {
      if (cx.mode === 'live') {
        const { state } = cx
        const firstLine = state.doc.lineAt(ref.from)
        const lastLine = state.doc.lineAt(ref.to)
        for (let n = firstLine.number; n <= lastLine.number; n++) {
          const classes = ['cm-codeblock-line']
          if (n === firstLine.number) classes.push('cm-codeblock-first')
          if (n === lastLine.number) classes.push('cm-codeblock-last')
          cx.line(state.doc.line(n).from, classes.join(' '))
        }
        const info = ref.node.getChild('CodeInfo')
        if (info) {
          const lang = state.sliceDoc(info.from, info.to)
          cx.widget(firstLine.to, firstLine.to, new CodeLangWidget(lang))
        }
      }
      return false
    },
  },
})
