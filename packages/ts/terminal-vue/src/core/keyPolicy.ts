/**
 * The skip-shell keyboard policy: while a terminal has focus, which chords
 * belong to the app and which belong to the shell.
 *
 * ONE pure function, `routeChord`, answers it, and both sides read that answer:
 * the module's xterm key handler (`createKeyHandler`) and, through it, the
 * window's keydown dispatcher. Nothing here imports Vue or the frame; the frame's
 * chord matcher and `when` evaluator come in as functions.
 *
 * A chord goes to the app only when the command that would win it is in the
 * skip set; every other chord goes to the shell.
 */

/**
 * The slice of a frame command the policy reads.
 *
 * @experimental
 */
export interface ChordCommand {
  id: string
  keybinding?: string
  when?: string
}

/**
 * The two user settings the policy reads: the skip-shell list and the switch that narrows it.
 *
 * @experimental
 */
export interface KeyPolicyConfig {
  /**
   * Command ids added to (or, with a `-` prefix, removed from) the default skip
   * set. A trailing `*` matches a prefix: `terminal.*`.
   */
  commandsToSkipShell: readonly string[]
  /** Narrow the skip set to the command palette: every other app chord goes to the shell. */
  sendKeybindingsToShell: boolean
}

/**
 * The command palette's commands: the one thing `sendKeybindingsToShell` leaves.
 *
 * @experimental
 */
export const PALETTE_COMMANDS: readonly string[] = ['shell.commandPaletteCommands']

/**
 * The default skip set: the palette, the frame's pane and panel toggles, the
 * settings surface, the frame's peer-tab commands and every `terminal.*`
 * command. `shell.closeTab` is in the set on macOS only (see
 * `MAC_ONLY_SKIP_SHELL`): its desktop chord mod+w is cmd+w there, which no shell
 * uses, but ctrl+w on Windows and Linux is readline's delete-word. In a browser
 * the chord never reaches the page.
 *
 * @experimental
 */
export const DEFAULT_COMMANDS_TO_SKIP_SHELL: readonly string[] = [
  ...PALETTE_COMMANDS,
  'shell.togglePanels',
  'shell.maximizePanels',
  'shell.togglePane.*',
  'shell.focusPane.*',
  'shell.openSettings',
  'shell.nextTab',
  'shell.previousTab',
  'shell.closeTab',
  'shell.reopenClosedTab',
  'shell.moveTab*',
  'terminal.*',
]

/**
 * Default-skipped commands that are skipped on macOS only, because their `mod`
 * chord is a shell key when `mod` is Ctrl. A `commandsToSkipShell` entry still
 * overrides this either way.
 */
const MAC_ONLY_SKIP_SHELL: readonly string[] = ['shell.closeTab']

function matchesPattern(id: string, pattern: string): boolean {
  return pattern.endsWith('*') ? id.startsWith(pattern.slice(0, -1)) : id === pattern
}

/**
 * Is `commandId` in the effective skip set for this configuration on this OS?
 *
 * @experimental
 */
export function isSkipShell(commandId: string, config: KeyPolicyConfig, mac: boolean): boolean {
  if (config.sendKeybindingsToShell) return PALETTE_COMMANDS.includes(commandId)
  let skipped =
    (mac || !MAC_ONLY_SKIP_SHELL.includes(commandId)) &&
    DEFAULT_COMMANDS_TO_SKIP_SHELL.some((p) => matchesPattern(commandId, p))
  for (const entry of config.commandsToSkipShell) {
    if (entry.startsWith('-')) {
      if (matchesPattern(commandId, entry.slice(1))) skipped = false
    } else if (matchesPattern(commandId, entry)) skipped = true
  }
  return skipped
}

/**
 * Where a chord goes: to the shell, or to the app with the command it runs.
 *
 * @experimental
 */
export type ChordRoute =
  | { side: 'shell' }
  | {
      side: 'app'
      command: ChordCommand
      /**
       * The window dispatcher will run this command itself from a terminal's
       * (editable) textarea. False when its `when` does not name `inputFocus`:
       * the key handler runs it and stops the event, so the result does not
       * depend on the dispatcher's rule for text controls.
       */
      dispatcher: boolean
    }

/**
 * What `routeChord` reads besides the key event: the commands, the settings, the platform, and the
 * frame's chord matcher and `when` evaluator.
 *
 * @experimental
 */
export interface RouteInput {
  /** Every command in registration order (the dispatcher's list). */
  commands: readonly ChordCommand[]
  config: KeyPolicyConfig
  /** Is this macOS? `mod` is Cmd there and Ctrl elsewhere. */
  mac: boolean
  /** Does the event match the portable chord (`mod+shift+p`) on this OS? */
  matches(event: KeyboardEvent, chord: string): boolean
  /** Does the `when` clause hold with a terminal focused? */
  holds(when: string): boolean
}

const namesInputFocus = (when: string | undefined) =>
  when !== undefined && /(^|[^A-Za-z0-9_.-])inputFocus([^A-Za-z0-9_.-]|$)/.test(when)

/**
 * Who owns this chord while a terminal has focus. The winner is chosen the way
 * the dispatcher chooses: newest registration first, a command whose `when`
 * holds beats one with none. The chord is the app's only if that winner is in
 * the skip set.
 *
 * @experimental
 */
export function routeChord(event: KeyboardEvent, input: RouteInput): ChordRoute {
  let fallback: ChordCommand | undefined
  let winner: ChordCommand | undefined
  for (let i = input.commands.length - 1; i >= 0; i--) {
    const command = input.commands[i]!
    if (!command.keybinding || !input.matches(event, command.keybinding)) continue
    if (command.when === undefined) {
      fallback ??= command
      continue
    }
    if (!input.holds(command.when)) continue
    winner = command
    break
  }
  const chosen = winner ?? fallback
  if (!chosen || !isSkipShell(chosen.id, input.config, input.mac)) return { side: 'shell' }
  return { side: 'app', command: chosen, dispatcher: namesInputFocus(chosen.when) }
}

export interface PlatformChordContext {
  mac: boolean
  hasSelection: boolean
}

/**
 * The platform-specific action of a chord, such as copy or paste.
 *
 * @experimental
 */
export type PlatformChordAction =
  | { kind: 'send'; data: string }
  | { kind: 'copy' }
  | { kind: 'paste' }
  /** Consume the chord: nothing is sent to the shell and nothing else happens. */
  | { kind: 'swallow' }

/**
 * The per-platform terminal chords: macOS cmd+left/right and cmd+backspace edit
 * the line, opt+left/right move by word; elsewhere ctrl+shift+c and ctrl+shift+v
 * copy and paste, since plain ctrl+c and ctrl+v belong to the shell.
 * ctrl+shift+c is always consumed: with nothing selected it does nothing,
 * because xterm would encode it as \x03 (an interrupt). cmd+c and cmd+v on
 * macOS are the browser's own and need no handling.
 *
 * @experimental
 */
export function platformChord(
  event: KeyboardEvent,
  ctx: PlatformChordContext,
): PlatformChordAction | undefined {
  const key = event.key.toLowerCase()
  if (ctx.mac) {
    if (event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
      if (key === 'arrowleft') return { kind: 'send', data: '\x01' }
      if (key === 'arrowright') return { kind: 'send', data: '\x05' }
      if (key === 'backspace') return { kind: 'send', data: '\x15' }
    }
    if (event.altKey && !event.metaKey && !event.ctrlKey && !event.shiftKey) {
      if (key === 'arrowleft') return { kind: 'send', data: '\x1bb' }
      if (key === 'arrowright') return { kind: 'send', data: '\x1bf' }
    }
    return undefined
  }
  if (event.ctrlKey && event.shiftKey && !event.altKey && !event.metaKey) {
    if (key === 'c') return ctx.hasSelection ? { kind: 'copy' } : { kind: 'swallow' }
    if (key === 'v') return { kind: 'paste' }
  }
  return undefined
}
