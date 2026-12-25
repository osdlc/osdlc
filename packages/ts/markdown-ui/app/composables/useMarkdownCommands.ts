/**
 * Reactive window onto the engine's command catalogue for one editor view.
 * The catalogue is the ONE command list: plugin commands reach it through
 * `mdEditorPlugins` (`useMarkdownPlugins.ts`), so nothing is merged here.
 *
 * Reactivity mechanism: the catalogue's `commandStates` is a pure read of
 * `EditorState`, so the composable owns a version counter and bumps it from
 * an `EditorView.updateListener` on doc, selection, or configuration change.
 * The listener is attached to a LIVE view via `StateEffect.appendConfig` —
 * `useMarkdownEditor` creates the view before this composable ever sees it,
 * so create-time extension wiring is not available, and appended config
 * survives compartment reconfiguration (mode switches). A remounted editor
 * (edit ↔ read) surfaces as a new view on the ref and gets its own listener.
 */

import { StateEffect } from '@codemirror/state'
import { EditorView } from '@codemirror/view'
import {
  allCommands,
  commandStates,
  runCommand,
  type CommandState,
  type EditorCommand,
} from '@osdlc/markdown-editor'
import { computed, ref, watch, type ComputedRef, type ShallowRef } from 'vue'

/**
 * What {@link useMarkdownCommands} returns. The toolbar and the insert, bubble
 * and table menus take these as their `commands`, `states` and `run` props.
 * Destructure it in `setup`, so that the template unwraps the two refs.
 *
 * @experimental
 */
export interface UseMarkdownCommandsReturn {
  /** The compiled catalogue, in plugin order. Empty while no view. */
  commands: ComputedRef<readonly EditorCommand[]>
  /** Active/enabled by command id, refreshed on selection/doc/config change. */
  states: ComputedRef<Record<string, CommandState>>
  /** Run by id. `false` when unknown, disabled, or no view. */
  run: (id: string) => boolean
}

/**
 * The commands of one editor view, with their live state and a way to run
 * them. Use it to build a toolbar or menu of your own over an editor, and pass
 * the `view` ref that `useMarkdownEditor` returns. The commands follow the ref,
 * so an editor that mounts later, or goes away and comes back, is picked up.
 * `MdSurface` already does this for its own toolbar and menus. Call it in
 * `setup`. To list the commands in a command palette, pass them to
 * {@link projectMarkdownCommands}.
 *
 * @experimental
 */
export function useMarkdownCommands(
  view: ShallowRef<EditorView | null>,
): UseMarkdownCommandsReturn {
  const version = ref(0)

  let attached: EditorView | null = null
  watch(
    view,
    (current) => {
      version.value++
      if (!current || current === attached) return
      attached = current
      current.dispatch({
        effects: StateEffect.appendConfig.of(
          EditorView.updateListener.of((update) => {
            if (
              update.docChanged ||
              update.selectionSet ||
              update.transactions.some((tr) => tr.reconfigured)
            ) {
              version.value++
            }
          }),
        ),
      })
    },
    // Sync flush: the listener must be on BEFORE any dispatch against a
    // freshly swapped-in view, or those updates go unseen.
    { immediate: true, flush: 'sync' },
  )

  const commands = computed<readonly EditorCommand[]>(() => {
    void version.value
    const current = view.value
    return current ? allCommands(current.state) : []
  })

  const states = computed<Record<string, CommandState>>(() => {
    void version.value
    const current = view.value
    return current ? commandStates(current.state) : {}
  })

  function run(id: string): boolean {
    const current = view.value
    return current ? runCommand(current, id) : false
  }

  return { commands, states, run }
}

/**
 * Palette-row shape for markdown commands. Structurally matches a host
 * app's command contribution shape WITHOUT importing the host's types, so the
 * host that has both does the registration call.
 *
 * @experimental
 */
export interface MdCommandContribution {
  id: string
  title: string
  run: () => void
  keybinding?: string
}

/**
 * Project catalogue commands into palette rows, titled `'Markdown: Bold'` style.
 *
 * @experimental
 */
export function projectMarkdownCommands(
  commands: readonly EditorCommand[],
  run: (id: string) => boolean,
  options: { titlePrefix?: string } = {},
): MdCommandContribution[] {
  const prefix = options.titlePrefix ?? 'Markdown: '
  return commands.map((command) => ({
    id: command.id,
    title: prefix + command.label,
    run: () => {
      run(command.id)
    },
    ...(command.keybinding !== undefined ? { keybinding: command.keybinding } : {}),
  }))
}
