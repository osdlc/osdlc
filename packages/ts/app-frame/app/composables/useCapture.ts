// The ⌘K surface: one key, one surface, two modes.
//
// `⌘K` dispatches the `shell.commandPalette` command. What that
// command OPENS is decided here, at open time: capture mode when the module
// owning the current route contributes a `shell:capture` extension, command
// mode when it does not. A product that contributes nothing therefore sees the
// palette it always saw, on the key it always used.
//
// The two ways back to commands from the bar are a leading `>` (which carries
// the rest of the text over as the palette's query) and `⇧⌘P` (which leaves
// the typed text alone). Both land in `switchToCommands`, and `⎋` from there
// returns to the bar with the text still in it.
//
// SPA-only module singleton, like `useContributions.ts`'s registry and for the
// same reason: one store per app instance, and no `useState` so the frame's
// unit tests can drive the surface with no Nuxt runtime.
import { computed, reactive, shallowRef, watch, type ComputedRef } from 'vue'

import { activeModuleId, useExtensionPoint, type ExtensionContribution } from './useContributions'

/**
 * The extension point a module contributes its capture surface into.
 *
 * @experimental
 */
export const CAPTURE_EXTENSION_POINT = 'shell:capture'

/**
 * Which half of the surface is on screen.
 *
 * @experimental
 */
export type CaptureMode = 'capture' | 'commands'

/**
 * The state of the ⌘K surface: whether it is open, in which mode, and what is
 * typed in it.
 *
 * @experimental
 */
export interface CaptureState {
  /** The surface is on screen, in `mode`. */
  open: boolean
  mode: CaptureMode
  /** What is in the capture bar. Survives a trip through command mode. */
  text: string
  /** What `open({ text })` seeded the bar with; `null` when it opened empty. */
  seed: string | null
  /** Opaque payload from `open({ context })`, handed to the provider as-is. */
  context: unknown
  /**
   * The palette's starting query when command mode was reached FROM the bar,
   * `null` when command mode was opened directly. Being non-null is also what
   * "reached from capture" means: it puts the mode chip in the palette and
   * sends `⎋` back to the bar instead of closing the surface.
   */
  query: string | null
}

const state = reactive<CaptureState>({
  open: false,
  mode: 'capture',
  text: '',
  seed: null,
  context: null,
  query: null,
})

/**
 * What `useCapture().open()` takes. With none of them, the surface opens empty,
 * in the mode {@link arbitrateMode} picks for the current route.
 *
 * @experimental
 */
export interface CaptureOpenOptions {
  /** Starting text for the bar. */
  text?: string
  /** Handed to the provider as its `context` prop. The frame never reads it. */
  context?: unknown
  /** Open in this mode instead of asking the arbiter. */
  mode?: CaptureMode
}

/**
 * The `shell:capture` contributions made by the module that owns `path`,
 * lowest `order` first. Only the owning module's contributions count: capture
 * is about what the person is looking at, so a module contributing a surface
 * cannot answer for a route that is not its own.
 *
 * @experimental
 */
export function captureProvidersFor(path: string): ExtensionContribution[] {
  const owner = activeModuleId(path)
  if (owner === undefined) return []
  return useExtensionPoint(CAPTURE_EXTENSION_POINT).value.filter((c) => c.from === owner)
}

/**
 * The mode `⌘K` opens on `path`: capture where that route's module offers it.
 *
 * @experimental
 */
export function arbitrateMode(path: string): CaptureMode {
  return captureProvidersFor(path).length > 0 ? 'capture' : 'commands'
}

/**
 * The provider ShellCapture renders, as a computed over the registry and the
 * route. The first contribution by order wins — a surface is one field and one
 * proposal, so a second contribution from the same module is a mistake the
 * frame resolves rather than stacks.
 *
 * @experimental
 */
export function useCaptureProvider(): ComputedRef<ExtensionContribution | undefined> {
  const route = useRoute()
  const contributions = useExtensionPoint(CAPTURE_EXTENSION_POINT)
  return computed(() => {
    const owner = activeModuleId(route.path)
    if (owner === undefined) return undefined
    return contributions.value.find((c) => c.from === owner)
  })
}

/**
 * The route the arbiter reads. `useRoute()` is a Nuxt auto-import that the
 * frame's unit tests do not have; with no router there is no active module,
 * which is the same answer a route outside every module gives.
 */
function routePath(): string {
  return typeof useRoute === 'function' ? useRoute().path : '/'
}

function open(options: CaptureOpenOptions = {}): void {
  state.mode = options.mode ?? arbitrateMode(routePath())
  state.text = options.text ?? ''
  state.seed = options.text ?? null
  state.context = options.context ?? null
  state.query = null
  state.open = true
}

/** A closed surface holds nothing: the next open starts from a clean bar. */
function close(): void {
  state.open = false
  state.mode = 'capture'
  state.text = ''
  state.seed = null
  state.context = null
  state.query = null
}

/** What `⌘K` does: close what is open, else open in the arbitrated mode. */
function toggle(): void {
  if (state.open) close()
  else open()
}

/**
 * Leave the bar for the palette, keeping the surface open.
 *
 * `query` is what the palette starts filtering on — the text after a leading
 * `>`. Omitted (the `⇧⌘P` route) the palette starts empty, because the
 * sentence someone was capturing is not a command they were searching for.
 * Either way `state.text` is untouched, so `⎋` restores the bar as it was.
 *
 * A palette with nothing to go back to (opened directly, or just chosen from)
 * is left alone: a non-null `query` claims the palette was reached from the
 * bar, so setting it there would send the palette's next closing write to a
 * bar nobody opened. That is the select path of the commands verb itself:
 * `commandChosen` drops `query`, the verb lands here, and the palette's own
 * `open = false` then closes the surface like any other chosen command.
 */
function switchToCommands(query?: string): void {
  if (state.open && state.mode === 'commands' && state.query === null) return
  state.mode = 'commands'
  state.query = query ?? ''
  state.open = true
}

/** `⎋` in command mode reached from the bar. */
function backToCapture(): void {
  state.mode = 'capture'
  state.query = null
}

/**
 * A command was CHOSEN rather than the palette dismissed.
 *
 * Dropping `query` is what tells the write that follows — `DsCommandPalette`
 * sets its own `open` to false on select — to close the surface instead of
 * returning to the bar. The surface is left OPEN until then, so a verb that
 * moves the surface itself (the shell's own ⌘K verbs) acts on the state the
 * person chose from rather than on a surface already torn down.
 */
function commandChosen(): void {
  state.query = null
}

/**
 * The palette asked to close. From capture that means "back to the bar"; opened
 * directly it means the surface is done. It also sees the write a select makes
 * after `commandChosen`, which is what closes the surface behind a verb.
 */
function dismissCommands(): void {
  if (!state.open || state.mode !== 'commands') return
  if (state.query !== null) backToCapture()
  else close()
}

/**
 * Empty the bar for the next entry — after a commit that stays, or a first `⎋`.
 * The seed goes with it: what the surface was opened with is not what the next
 * sentence starts from.
 */
function clearText(): void {
  state.text = ''
  state.seed = null
}

/**
 * The bar's `v-model` writer, and where the leading `>` is read. Typing it as
 * the first character hands the rest to the palette and strips it from the
 * text, so returning from command mode does not re-trigger the switch.
 */
function setText(value: string): void {
  if (state.mode === 'capture' && value.startsWith('>')) {
    const rest = value.slice(1)
    state.text = rest
    switchToCommands(rest)
    return
  }
  state.text = value
}

// ── The `shell:capture` contract (docs/guide/shell-capture.md) ──

/**
 * What a provider tells the bar to show about itself, as the `status` event.
 *
 * @experimental
 */
export interface CaptureStatus {
  /** A request is in flight: the bar shows a spinner instead of the readout. */
  busy?: boolean
  /** 0–1, or null when nothing has been interpreted (or the person edited it). */
  confidence?: number | null
}

/**
 * What a provider emits when it has committed, as the `commit` event.
 *
 * @experimental
 */
export interface CaptureCommit {
  /** Keep the surface open with the bar cleared, for a run of entries (⌘⏎). */
  stay?: boolean
  /** One line for the toast. Nothing is shown without it. */
  summary?: string
}

/**
 * What a provider exposes (`defineExpose`) for the bar's keys to reach. Every
 * member is optional: the shell calls what is there and does nothing for what
 * is not, so a provider with no fields and no alternatives is still valid.
 *
 * @experimental
 */
export interface CaptureProviderExpose {
  /** ⏎ (`stay: false`) and ⌘⏎ (`stay: true`). */
  submit?: (options: { stay: boolean }) => void
  /** Unmodified ↑ (-1) and ↓ (+1). */
  cycle?: (step: 1 | -1) => void
  /** ⇥: move focus into the provider's own fields. */
  focusFields?: () => void
}

/**
 * The capture surface's state and the verbs that move it.
 *
 * `open({ text })` is the seam a page uses to start a capture with something
 * already typed — the catalog's "Log this".
 *
 * @experimental
 */
export function useCapture() {
  return {
    state,
    open,
    close,
    toggle,
    switchToCommands,
    backToCapture,
    commandChosen,
    dismissCommands,
    setText,
    clearText,
  }
}

/**
 * Take a value as the ⌘K surface opens, before the surface moves focus.
 * `current()` is what was taken while the surface is open, `null` once it
 * closes. It is reactive, so a computed over it follows the surface.
 *
 * @experimental
 */
export function trackSurfaceOpen<T>(take: () => T): {
  current: () => T | null
  stop: () => void
} {
  const held = shallowRef<T | null>(state.open ? take() : null)
  // `sync`, so the value lands in the same tick as the open, before the
  // surface renders and takes focus.
  const stop = watch(
    () => state.open,
    (now) => (held.value = now ? take() : null),
    { flush: 'sync' },
  )
  return { current: () => (state.open ? held.value : null), stop }
}

/**
 * Test-only: put the surface back to its boot state between suites.
 *
 * @experimental
 */
export function resetCapture(): void {
  close()
}
