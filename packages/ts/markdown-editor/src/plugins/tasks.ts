/**
 * Task list items: the `- [ ]` marker renders as a checkbox widget. Owns the
 * list.task toggle command.
 */

import { type EditorView, WidgetType } from '@codemirror/view'
import { toggleTaskList } from '../commands.ts'
import type { EditorCommand } from '../commands/catalogue.ts'
import { defineEditorPlugin } from '../plugin.ts'
import { enclosing } from '../tree.ts'

/**
 * Replaces a `- [ ]` / `- [x]` task marker. Clicking dispatches a minimal
 * one-character change at the marker's state character, so undo/redo and
 * collaborative edits behave.
 */
export class CheckboxWidget extends WidgetType {
  constructor(
    readonly checked: boolean,
    /** Document position of the character inside the brackets. */
    readonly statePos: number,
  ) {
    super()
  }

  override eq(other: CheckboxWidget): boolean {
    return other.checked === this.checked && other.statePos === this.statePos
  }

  override toDOM(view: EditorView): HTMLElement {
    const wrap = document.createElement('span')
    wrap.className = 'cm-task-marker'
    const box = document.createElement('input')
    box.type = 'checkbox'
    box.checked = this.checked
    box.setAttribute('aria-label', 'Toggle task')
    box.addEventListener('mousedown', (event) => event.preventDefault())
    box.addEventListener('click', (event) => {
      event.preventDefault()
      if (view.state.readOnly) return
      view.dispatch({
        changes: { from: this.statePos, to: this.statePos + 1, insert: this.checked ? ' ' : 'x' },
        userEvent: 'input.toggle-task',
      })
    })
    wrap.appendChild(box)
    return wrap
  }

  override ignoreEvent(): boolean {
    return true
  }
}

const listTask: EditorCommand = {
  id: 'list.task',
  label: 'Task list',
  icon: 'i-lucide-list-todo',
  group: 'list',
  scope: 'block',
  run: toggleTaskList,
  isActive: (state) =>
    enclosing(state, state.selection.main.from, state.selection.main.to, 'Task') !== null,
  slash: { keywords: ['todo', 'checkbox', 'checklist'], detail: '- [ ] task' },
}

export const tasksPlugin = defineEditorPlugin({
  id: 'core.tasks',
  commands: [listTask],
  inline: {
    TaskMarker: (ref, cx) => {
      const checked = /x/i.test(cx.state.sliceDoc(ref.from, ref.to))
      const task = ref.node.parent
      const listItem = task?.parent
      const listMark = listItem?.getChild('ListMark')
      // Widen over the list marker only when it shares the task marker's line:
      // `-\n  [ ] foo` is a task too, and a widget can't cover the break.
      const sameLine =
        listMark !== null &&
        listMark !== undefined &&
        listMark.from < ref.from &&
        cx.state.doc.lineAt(listMark.from).number === cx.state.doc.lineAt(ref.from).number
      const from = sameLine ? listMark.from : ref.from
      if (cx.mode === 'live' && !cx.active) {
        cx.widget(from, ref.to, new CheckboxWidget(checked, ref.from + 1))
      }
      if (checked && task && task.to > ref.to) {
        cx.mark(ref.to, task.to, 'cm-task-checked')
      }
      return false
    },
  },
})
