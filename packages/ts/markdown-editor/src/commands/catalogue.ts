/**
 * The command catalogue: every {@link EditorCommand} the compiled plugins
 * contribute, with pure state queries and one run entry point for toolbars,
 * palettes, and slash menus.
 */

import type { EditorState } from '@codemirror/state'
import type { Command, EditorView } from '@codemirror/view'
import { pluginsFacet } from '../plugin.ts'
import { activeCellEditor, cellEditorOpen } from '../plugins/table-cell-editor.ts'

/**
 * The section of a command menu or palette a command is listed under.
 *
 * @experimental
 */
export type CommandGroup = 'format' | 'heading' | 'list' | 'block' | 'insert' | 'link' | 'editor'

/**
 * Where a command can act. `'inline'`: within one line of inline
 * markdown, so it also runs inside an open table cell editor. `'block'`:
 * inserts or reshapes blocks or line breaks, so it is disabled while a cell
 * editor is open. `'document'`: acts on the note or the table as a whole.
 *
 * @experimental
 */
export type CommandScope = 'inline' | 'block' | 'document'

/**
 * One entry of the command catalogue: the label, icon, chord and scope a host
 * needs to list it, and the CodeMirror command that runs it.
 */
export interface EditorCommand {
  /** `'format.bold'`, `'link.insert'`, `'editor.save'`. */
  id: string
  label: string
  /** Icon class, e.g. `'i-lucide-bold'`. */
  icon?: string
  /**
   * Portable chord spelling, e.g. `'mod+shift+k'`. Load-bearing: `keys.ts`
   * derives the plugin's key binding from it (`keymapFromCommands`), so a
   * plugin omitted with `omit` loses the chord with the command.
   */
  keybinding?: string
  group: CommandGroup
  /** Default `'document'`. See {@link CommandScope}. */
  scope?: CommandScope
  run: Command
  /**
   * Payload entry point, for commands whose real work needs data the chrome
   * supplies (e.g. `insert.attachment` with picked `File`s). `runCommand`
   * prefers it when called with a payload; `run` stays the no-payload path.
   */
  runWith?(view: EditorView, payload: unknown): boolean
  /** Consume the key event when the derived keymap binding runs (see `keys.ts`). */
  preventDefault?: boolean
  isActive?(state: EditorState): boolean
  /** Default: `!state.readOnly`. */
  isEnabled?(state: EditorState): boolean
  /** Slash-menu entry; `false` keeps the command out of the menu. */
  slash?: { keywords?: string[]; detail?: string } | false
}

/** Whether a command is on at the cursor (`active`) and may run now (`enabled`). */
export interface CommandState {
  active: boolean
  enabled: boolean
}

/**
 * Every command the compiled plugins contribute, in plugin order.
 *
 * @experimental
 */
export function allCommands(state: EditorState): readonly EditorCommand[] {
  return state.facet(pluginsFacet).commands
}

/**
 * Where `command` can act; `'document'` when it names no scope.
 *
 * @experimental
 */
export function commandScope(command: EditorCommand): CommandScope {
  return command.scope ?? 'document'
}

function stateOf(command: EditorCommand, state: EditorState): CommandState {
  const blocked = commandScope(command) === 'block' && cellEditorOpen(state)
  return {
    active: command.isActive?.(state) ?? false,
    enabled: !blocked && (command.isEnabled ? command.isEnabled(state) : !state.readOnly),
  }
}

/**
 * Active/enabled state of every command, keyed by id. Pure.
 *
 * @experimental
 */
export function commandStates(state: EditorState): Record<string, CommandState> {
  const states: Record<string, CommandState> = {}
  for (const command of allCommands(state)) states[command.id] = stateOf(command, state)
  return states
}

/**
 * The command with `id`, or `undefined` when no installed plugin contributes it.
 *
 * @experimental
 */
export function findCommand(state: EditorState, id: string): EditorCommand | undefined {
  return allCommands(state).find((command) => command.id === id)
}

/**
 * Run the command with `id`. `false` when unknown or disabled. With a
 * `payload`, a command's `runWith` is preferred; a command without one gets
 * its plain `run` (the payload is dropped). An inline command runs on the
 * open table cell editor, if any.
 *
 * @experimental
 */
export function runCommand(view: EditorView, id: string, payload?: unknown): boolean {
  const command = findCommand(view.state, id)
  if (!command || !stateOf(command, view.state).enabled) return false
  const target = (commandScope(command) === 'inline' && activeCellEditor(view)) || view
  if (payload !== undefined && command.runWith) return command.runWith(target, payload)
  return command.run(target)
}
