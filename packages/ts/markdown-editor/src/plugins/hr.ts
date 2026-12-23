/**
 * Horizontal rules: `---` renders as a rule widget in live mode. Owns the
 * insert.hr command.
 */

import { EditorSelection, type StateCommand } from '@codemirror/state'
import { WidgetType } from '@codemirror/view'
import { insertedLength } from '../commands.ts'
import type { EditorCommand } from '../commands/catalogue.ts'
import { defineEditorPlugin } from '../plugin.ts'

/** Replaces a `---` thematic-break line with a rendered rule. */
export class HrWidget extends WidgetType {
  override eq(): boolean {
    return true
  }

  override toDOM(): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'cm-hr-widget'
    wrap.appendChild(document.createElement('hr'))
    return wrap
  }
}

/**
 * Insert `---` on its own line below the cursor's line. A blank line is added
 * before it only when the cursor's line has content — `text\n---` would parse
 * as a Setext heading, not a rule. A blank cursor line whose predecessor is
 * also blank (or absent) takes the `---` itself.
 */
export const insertHorizontalRule: StateCommand = ({ state, dispatch }) => {
  if (state.readOnly) return false
  const ruled = new Set<number>()
  const spec = state.changeByRange((range) => {
    const line = state.doc.lineAt(range.head)
    // Several cursors on one line insert one rule.
    if (ruled.has(line.number)) return { range }
    ruled.add(line.number)
    const blank = line.text.trim().length === 0
    const prevBlank = line.number === 1 || state.doc.line(line.number - 1).text.trim().length === 0
    if (blank && prevBlank) {
      return {
        changes: { from: line.from, to: line.to, insert: '---' },
        range: EditorSelection.cursor(line.from + 3),
      }
    }
    // `state.lineBreak`, not '\n' — see `toggleCallout` in callouts.ts.
    const br = state.lineBreak
    const insert = blank ? `${br}---` : `${br}${br}---`
    return {
      changes: { from: line.to, insert },
      range: EditorSelection.cursor(line.to + insertedLength(state, insert)),
    }
  })
  dispatch(state.update(spec, { userEvent: 'input', scrollIntoView: true }))
  return true
}

const insertHr: EditorCommand = {
  id: 'insert.hr',
  label: 'Horizontal rule',
  icon: 'i-lucide-minus',
  group: 'insert',
  scope: 'block',
  run: insertHorizontalRule,
  slash: { keywords: ['divider', 'rule', 'hr', 'separator'], detail: '--- divider' },
}

export const hrPlugin = defineEditorPlugin({
  id: 'core.hr',
  commands: [insertHr],
  inline: {
    HorizontalRule: (ref, cx) => {
      if (cx.mode === 'live' && !cx.active) {
        cx.widget(ref.from, ref.to, new HrWidget())
      }
      return false
    },
  },
})
