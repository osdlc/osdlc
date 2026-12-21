/**
 * `/` slash-menu completion source. Lists every enabled catalogue
 * command with a slash entry (`slash !== false`), grouped into sections
 * (heading, list, block, insert first; other groups follow), filtered over
 * label + slash keywords. Applying deletes the `/query` text and runs the
 * command. Triggers only where the line prefix is whitespace and the
 * position is not inside code (per the syntax tree).
 */

import type {
  Completion,
  CompletionContext,
  CompletionResult,
  CompletionSection,
} from '@codemirror/autocomplete'
import type { EditorState } from '@codemirror/state'
import { allCommands, type EditorCommand, runCommand } from '../commands/catalogue.ts'
import { defineEditorPlugin } from '../plugin.ts'
import { inCode } from '../tree.ts'

/** Menu section order: the four core groups first, the rest after, stably. */
const SECTION_RANK: Record<string, number> = {
  heading: 0,
  list: 1,
  block: 2,
  insert: 3,
  format: 4,
  link: 5,
  editor: 6,
}

const sections = new Map<string, CompletionSection>()

function sectionFor(group: string): CompletionSection {
  let section = sections.get(group)
  if (!section) {
    section = { name: group, rank: SECTION_RANK[group] ?? 99 }
    sections.set(group, section)
  }
  return section
}

/** The command behind a slash-menu completion, for the chrome renderers. */
const commandOf = new WeakMap<Completion, EditorCommand>()

/** The {@link EditorCommand} a slash completion was built from; undefined for other sources' options. */
export function slashCommand(completion: Completion): EditorCommand | undefined {
  return commandOf.get(completion)
}

function isEnabled(command: EditorCommand, state: EditorState): boolean {
  return command.isEnabled ? command.isEnabled(state) : !state.readOnly
}

/** Case-insensitive substring match over label and slash keywords. */
function matches(command: EditorCommand, query: string): boolean {
  if (command.label.toLowerCase().includes(query)) return true
  const keywords = command.slash === false ? [] : (command.slash?.keywords ?? [])
  return keywords.some((keyword) => keyword.toLowerCase().includes(query))
}

/**
 * The `/` completion source. Built-in filtering is bypassed (`filter: false`)
 * because CodeMirror matches labels only; keywords must count too.
 */
export function slashCompletionSource(context: CompletionContext): CompletionResult | null {
  const match = context.matchBefore(/\/[\w-]*$/)
  if (!match) return null
  const line = context.state.doc.lineAt(match.from)
  if (/\S/.test(context.state.sliceDoc(line.from, match.from))) return null
  if (inCode(context.state, context.pos)) return null

  const query = context.state.sliceDoc(match.from + 1, context.pos).toLowerCase()
  const options: Completion[] = []
  for (const command of allCommands(context.state)) {
    if (command.slash === false) continue
    if (!isEnabled(command, context.state)) continue
    if (query && !matches(command, query)) continue
    const option: Completion = {
      label: command.label,
      ...(command.slash?.detail !== undefined ? { detail: command.slash.detail } : {}),
      section: sectionFor(command.group),
      apply: (view, _completion, from, to) => {
        view.dispatch({ changes: { from, to }, userEvent: 'delete' })
        runCommand(view, command.id)
      },
    }
    commandOf.set(option, command)
    options.push(option)
  }
  if (!options.length) return null
  return { from: match.from, options, filter: false }
}

export const slashPlugin = defineEditorPlugin({
  id: 'core.slash',
  completions: [slashCompletionSource],
})
