import type { ContextValue } from '@osdlc/app-frame/app/utils/when'
import type { KeybindingOs } from '@osdlc/app-frame/app/utils/keybinding'
import { pickPress, type KeybindingEntry } from '@osdlc/app-frame/app/utils/keybindingRegistry'
import type { TerminalFrameHost } from '@osdlc/terminal-vue/module'

/**
 * The terminal host's `pickCommand`, from the frame's keybinding entries, OS and
 * context keys. `editable: false`: a terminal is no text control to the frame's
 * rule. Which chords leave it for the app is the skip-shell set's decision.
 */
export function terminalCommandPicker(
  entries: () => readonly KeybindingEntry[],
  os: () => KeybindingOs,
  contextKey: (key: string) => ContextValue | undefined,
): TerminalFrameHost['pickCommand'] {
  return (event, context) =>
    pickPress(entries(), event, os(), {
      editable: false,
      handled: false,
      lookup: (key) => context[key] ?? contextKey(key),
    })?.command
}
