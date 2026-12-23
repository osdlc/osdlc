import type { FlowStats, ViewMetrics } from '@osdlc/terminal-vue/core'

/** What the stories put on `window.__terminal` for the Playwright specs. */
export interface TerminalHook {
  text(): string
  /** The last `n` buffer lines: cheap enough to poll while output streams. */
  tail(n: number): string
  metrics(): ViewMetrics
  /** Per-frame flow timings (`TerminalStory.vue` turns `instrument` on). */
  flow(): FlowStats | undefined
  loseWebglContext(): boolean
  webglContexts(): number
  select(i: number): void
  cols(): number
  rows(): number
}

/** What the `terminal/Detach` stories put on `window.__detach` for the Playwright specs. */
export interface DetachHook {
  /** Detach the whole panel through the frame's host. */
  panel(): Promise<unknown>
  hidden(): string[]
  /** The window dock, as the title bar's button does it. */
  dock?(): void
  painted?: boolean
}

declare global {
  interface Window {
    __terminal: TerminalHook
    __detach?: DetachHook
  }
}
