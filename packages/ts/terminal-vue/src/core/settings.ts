/**
 * The terminal's user settings (`TerminalSettings`) and a small store over a
 * `Storage`. Vue-free.
 */
import type { KeyPolicyConfig } from './keyPolicy.ts'

/**
 * What closing a detached window does: `redock`, `background` or `kill`.
 *
 * @experimental
 */
export type DetachedClose = 'redock' | 'background' | 'kill'
/**
 * How a link in the terminal opens: `modClick` or `click`.
 *
 * @experimental
 */
export type LinkActivation = 'modClick' | 'click'
/**
 * When a pane closes because its shell exited: `onCleanExit` (exit code 0), `always` or `never`.
 *
 * @experimental
 */
export type CloseOnExit = 'onCleanExit' | 'always' | 'never'

/**
 * The terminal's settings: font, cursor, scrollback, renderer, keyboard policy, links and detach behaviour.
 *
 * @experimental
 */
export interface TerminalSettings extends KeyPolicyConfig {
  fontFamily: string
  fontSize: number
  cursorBlink: boolean
  scrollback: number
  /** Use the WebGL renderer. */
  gpu: boolean
  /** A `Profile.id` from the host; empty = the host's default. */
  defaultProfile: string
  macOptionIsMeta: boolean
  linkActivation: LinkActivation
  /**
   * What closing a detached window does: `redock` returns the layout to the main
   * window; `background` leaves the sessions running, unattached; `kill` ends them
   * (`module/detach.ts`, `framePolicy`).
   */
  detachedClose: DetachedClose
  /** Whether a pane closes when its shell exits. Drawing how the shell ended in one that stays is the panel's job. */
  closeOnExit: CloseOnExit
}

/**
 * The terminal settings a new store starts with.
 *
 * @experimental
 */
export const DEFAULT_SETTINGS: TerminalSettings = {
  fontFamily: '',
  fontSize: 13,
  cursorBlink: true,
  scrollback: 10_000,
  gpu: true,
  defaultProfile: '',
  macOptionIsMeta: false,
  commandsToSkipShell: [],
  sendKeybindingsToShell: false,
  linkActivation: 'modClick',
  detachedClose: 'redock',
  closeOnExit: 'onCleanExit',
}

const clampInt = (v: unknown, min: number, max: number, fallback: number): number =>
  typeof v === 'number' && Number.isFinite(v)
    ? Math.min(max, Math.max(min, Math.round(v)))
    : fallback

/**
 * Fill, coerce and clamp whatever was stored; unknown keys are dropped.
 *
 * @experimental
 */
export function normalizeSettings(raw: unknown): TerminalSettings {
  const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const d = DEFAULT_SETTINGS
  const bool = (k: keyof TerminalSettings, fallback: boolean) =>
    typeof r[k] === 'boolean' ? (r[k] as boolean) : fallback
  const str = (k: keyof TerminalSettings, fallback: string) =>
    typeof r[k] === 'string' ? (r[k] as string) : fallback
  const oneOf = <T extends string>(k: keyof TerminalSettings, allowed: readonly T[], fb: T): T =>
    allowed.includes(r[k] as T) ? (r[k] as T) : fb
  return {
    fontFamily: str('fontFamily', d.fontFamily),
    fontSize: clampInt(r.fontSize, 8, 32, d.fontSize),
    cursorBlink: bool('cursorBlink', d.cursorBlink),
    scrollback: clampInt(r.scrollback, 0, 100_000, d.scrollback),
    gpu: bool('gpu', d.gpu),
    defaultProfile: str('defaultProfile', d.defaultProfile),
    macOptionIsMeta: bool('macOptionIsMeta', d.macOptionIsMeta),
    commandsToSkipShell: Array.isArray(r.commandsToSkipShell)
      ? r.commandsToSkipShell.filter((e): e is string => typeof e === 'string' && e.length > 0)
      : [],
    sendKeybindingsToShell: bool('sendKeybindingsToShell', d.sendKeybindingsToShell),
    linkActivation: oneOf('linkActivation', ['modClick', 'click'], d.linkActivation),
    detachedClose: oneOf('detachedClose', ['redock', 'background', 'kill'], d.detachedClose),
    closeOnExit: oneOf('closeOnExit', ['onCleanExit', 'always', 'never'], d.closeOnExit),
  }
}

/**
 * The storage key the settings store reads and writes.
 *
 * @experimental
 */
export const SETTINGS_STORAGE_KEY = 'osdlc.terminal.settings.v1'

/** The key earlier releases wrote; read when the current key holds nothing. */
const LEGACY_SETTINGS_STORAGE_KEY = 'sdlc.terminal.settings.v1'

/**
 * A settings store: read, patch, reload and subscribe.
 *
 * @experimental
 */
export interface SettingsStore {
  get(): TerminalSettings
  set(patch: Partial<TerminalSettings>): void
  /**
   * Read storage again: another window's store wrote to it. Listeners hear the
   * new settings only if they changed.
   */
  reload(): void
  subscribe(listener: (settings: TerminalSettings) => void): () => void
}

/**
 * `storage` may be absent or throw (private windows); the store then lives in memory.
 *
 * @experimental
 */
export function createSettingsStore(storage?: Pick<Storage, 'getItem' | 'setItem'>): SettingsStore {
  /** What storage holds now, or undefined when it holds nothing readable. */
  const read = (): TerminalSettings | undefined => {
    try {
      const stored =
        storage?.getItem(SETTINGS_STORAGE_KEY) ?? storage?.getItem(LEGACY_SETTINGS_STORAGE_KEY)
      return stored ? normalizeSettings(JSON.parse(stored)) : undefined
    } catch {
      // Unreadable or corrupt.
      return undefined
    }
  }
  let current = read() ?? DEFAULT_SETTINGS
  const listeners = new Set<(s: TerminalSettings) => void>()
  return {
    get: () => current,
    reload() {
      const next = read()
      if (!next || JSON.stringify(next) === JSON.stringify(current)) return
      current = next
      for (const l of listeners) l(current)
    },
    set(patch) {
      current = normalizeSettings({ ...current, ...patch })
      try {
        storage?.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(current))
      } catch {
        // Not persisted; still applied.
      }
      for (const l of listeners) l(current)
    },
    subscribe(listener) {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
  }
}
