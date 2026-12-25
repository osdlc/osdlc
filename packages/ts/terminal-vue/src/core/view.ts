/**
 * The xterm 6.0 view: WebGL with a DOM fallback on context loss, plus fit,
 * search, unicode 11, web links, clipboard and images. Vue-free; the layer's
 * `<TerminalView>` is a thin wrapper.
 *
 * The view is the `TerminalSink` a `TerminalClient` draws into. It measures
 * itself for the performance HUD: keydown to echo, parse time per write and
 * the active renderer.
 */
import type { ClipboardAddon, IClipboardProvider } from '@xterm/addon-clipboard'
import type { FitAddon } from '@xterm/addon-fit'
import type { ImageAddon } from '@xterm/addon-image'
import type { ISearchOptions, SearchAddon } from '@xterm/addon-search'
import type { Unicode11Addon } from '@xterm/addon-unicode11'
import type { WebLinksAddon } from '@xterm/addon-web-links'
import type { WebglAddon } from '@xterm/addon-webgl'
import type { Terminal, IDisposable, ITheme } from '@xterm/xterm'
import type { TerminalSink } from './client.ts'
import { MetricsRecorder, type RendererKind, type ViewMetrics } from './metrics.ts'
import type { LinkActivation } from './settings.ts'

/** The page's clipboard, for selection `c` only, as xterm's own browser provider does it. */
const browserClipboard: IClipboardProvider = {
  readText: async (selection) => (selection === 'c' ? navigator.clipboard.readText() : ''),
  writeText: async (selection, text) => {
    if (selection === 'c') await navigator.clipboard.writeText(text)
  },
}

/**
 * OSC 52 from the PTY may set the clipboard but never read it back: a `cat` of
 * a hostile file must not be able to exfiltrate what the user copied.
 */
export function writeOnlyClipboard(
  inner: IClipboardProvider = browserClipboard,
): IClipboardProvider {
  return {
    readText: () => '',
    writeText: (selection, text) => inner.writeText(selection, text),
  }
}

/** The xterm classes the view constructs; tests inject fakes (xterm cannot draw under jsdom). */
export interface XtermDeps {
  Terminal: typeof Terminal
  FitAddon: typeof FitAddon
  WebglAddon: typeof WebglAddon
  SearchAddon: typeof SearchAddon
  Unicode11Addon: typeof Unicode11Addon
  WebLinksAddon: typeof WebLinksAddon
  ClipboardAddon: typeof ClipboardAddon
  ImageAddon: typeof ImageAddon
}

/**
 * Wraps `load` so its result is shared by every caller, except a rejection: after a failed
 * load, the next call loads again.
 *
 * @internal
 */
export function cacheUntilRejected<T>(load: () => Promise<T>): () => Promise<T> {
  let pending: Promise<T> | undefined
  return () =>
    (pending ??= load().catch((error: unknown) => {
      pending = undefined
      throw error
    }))
}

/**
 * The xterm classes, loaded on first use. xterm's packages touch `self` when they load, so
 * they are not imported until a view is created; importing this package in Node stays safe.
 *
 * The packages ship UMD builds with no `exports` map. A bundler reads their ES module build; a
 * runtime that reads the CommonJS one has no named exports, and the classes are on `default`.
 */
export const loadXtermDeps: () => Promise<XtermDeps> = cacheUntilRejected(async () => {
  const named = <T extends object>(namespace: T): T => {
    const fallback = (namespace as { default?: unknown }).default
    return typeof fallback === 'object' && fallback !== null ? (fallback as T) : namespace
  }
  const [xterm, fit, webgl, search, unicode11, webLinks, clipboard, image] = await Promise.all([
    import('@xterm/xterm'),
    import('@xterm/addon-fit'),
    import('@xterm/addon-webgl'),
    import('@xterm/addon-search'),
    import('@xterm/addon-unicode11'),
    import('@xterm/addon-web-links'),
    import('@xterm/addon-clipboard'),
    import('@xterm/addon-image'),
  ])
  return {
    Terminal: named(xterm).Terminal,
    FitAddon: named(fit).FitAddon,
    WebglAddon: named(webgl).WebglAddon,
    SearchAddon: named(search).SearchAddon,
    Unicode11Addon: named(unicode11).Unicode11Addon,
    WebLinksAddon: named(webLinks).WebLinksAddon,
    ClipboardAddon: named(clipboard).ClipboardAddon,
    ImageAddon: named(image).ImageAddon,
  }
})

/**
 * The font a view uses when none is set (the setting's empty value).
 *
 * @experimental
 */
export const DEFAULT_FONT_FAMILY = 'ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'

/**
 * Options of `createTerminalView`.
 *
 * @experimental
 */
export interface TerminalViewOptions {
  fontFamily?: string
  fontSize?: number
  /** Lines of scrollback. Default 10,000, the host's screen model depth. */
  scrollback?: number
  cursorBlink?: boolean
  macOptionIsMeta?: boolean
  theme?: ITheme
  /** Use the WebGL renderer. Default true; false keeps the DOM renderer. */
  gpu?: boolean
  /** Start hidden: no WebGL until `setVisible(true)`. Default false. */
  hidden?: boolean
  /** Which click opens a link: with cmd or ctrl held (the default), or any click. */
  linkActivation?: LinkActivation
  /**
   * A link was activated, as `linkActivation` allows: a URL in the text, or an
   * OSC 8 hyperlink once the user confirmed its address. Default `window.open`.
   */
  onOpenLink?(event: MouseEvent, uri: string): void
  /**
   * Return false to keep a chord from the shell. The seam for the keyboard
   * policy (`createKeyHandler`); the view applies no policy itself.
   */
  keyHandler?(event: KeyboardEvent): boolean
  /** Session events that need no drawing (title, cwd, bell, exit, command marks). */
  events?: Omit<TerminalSink, 'write' | 'resized' | 'claimSize' | 'holdFit'>
  /** Fires, at most once per frame, when the metrics changed. */
  onMetrics?(metrics: ViewMetrics): void
  deps?: XtermDeps
}

/** Live WebGL contexts across every view on this page; browsers cap them near 16. */
let liveWebglContexts = 0
export const webglContextCount = (): number => liveWebglContexts

/**
 * The handle `createTerminalView` returns: write, fit, focus, theme and options, and dispose.
 *
 * @experimental
 */
export interface TerminalViewHandle extends TerminalSink {
  readonly term: Terminal
  readonly renderer: RendererKind
  readonly visible: boolean
  /** Keystrokes and pastes, as the string xterm produces. */
  onData(listener: (data: string) => void): IDisposable
  /**
   * Input xterm hands over as raw bytes, not text: X10-encoded mouse reports.
   * Pass them to the PTY as they are; UTF-8 encoding would mangle bytes over 127.
   */
  onBinary(listener: (data: Uint8Array) => void): IDisposable
  /**
   * The terminal's size changed by a fit: this view's own size. A size adopted
   * from the host through `resized` is not reported.
   */
  onResize(listener: (size: { cols: number; rows: number }) => void): IDisposable
  fit(): void
  focus(): void
  setTheme(theme: ITheme): void
  /** `gpu` false releases WebGL and true takes it back; `linkActivation` applies to the next click. */
  setOption<
    K extends
      | 'fontSize'
      | 'fontFamily'
      | 'cursorBlink'
      | 'scrollback'
      | 'macOptionIsMeta'
      | 'gpu'
      | 'linkActivation',
  >(
    key: K,
    value: NonNullable<TerminalViewOptions[K]>,
  ): void
  /** A hidden view releases its WebGL context; showing it takes one back. */
  setVisible(visible: boolean): void
  /** Switch the WebGL renderer on or off while the view is open; the same as `setOption('gpu', …)`. */
  setGpu(gpu: boolean): void
  findNext(query: string, options?: ISearchOptions): boolean
  findPrevious(query: string, options?: ISearchOptions): boolean
  clearSearch(): void
  /** Test and diagnostic hook: lose the WebGL context as a GPU reset would. False when there is none. */
  loseWebglContext(): boolean
  metrics(): ViewMetrics
  dispose(): void
}

/**
 * Create the xterm 6 view in `element`: WebGL renderer with a DOM fallback, and addons.
 * Resolves once xterm has loaded. It draws with `theme` until `setTheme`: to follow the
 * `--terminal-*` tokens, pass `readTerminalTheme` and call it again from `observeTheme`, as
 * `<TerminalView>` does.
 *
 * @experimental
 */
export async function createTerminalView(
  el: HTMLElement,
  opts: TerminalViewOptions = {},
): Promise<TerminalViewHandle> {
  const x = opts.deps ?? (await loadXtermDeps())
  let gpu = opts.gpu ?? true
  let linkActivation = opts.linkActivation ?? 'modClick'
  const recorder = new MetricsRecorder()

  const openLink = opts.onOpenLink ?? ((_e, uri) => window.open(uri, '_blank', 'noopener'))
  // xterm activates a link on any click; the modifier check is ours.
  const activates = (event: MouseEvent) =>
    linkActivation === 'click' || event.metaKey || event.ctrlKey

  const term = new x.Terminal({
    fontFamily: opts.fontFamily ?? DEFAULT_FONT_FAMILY,
    fontSize: opts.fontSize ?? 13,
    scrollback: opts.scrollback ?? 10_000,
    cursorBlink: opts.cursorBlink ?? true,
    macOptionIsMeta: opts.macOptionIsMeta ?? false,
    // unicode11 and the image addon use proposed APIs.
    allowProposedApi: true,
    // OSC 8 hyperlinks. Their text can hide the address, so it is shown and
    // confirmed first, as xterm's own handler does. xterm passes on http(s) only.
    linkHandler: {
      activate(event, uri) {
        if (!activates(event)) return
        // Tauri's dialog plugin replaces `confirm` with one that returns a promise.
        void Promise.resolve(
          window.confirm(`Open ${uri}?\n\nThe link's text can differ from this address.`),
        )
          .then((ok) => {
            if (ok) openLink(event, uri)
          })
          .catch((error: unknown) => {
            // oxlint-disable-next-line no-console
            console.warn('[terminal] could not open a link', error)
          })
      },
    },
    ...(opts.theme ? { theme: opts.theme } : {}),
  })

  const fitAddon = new x.FitAddon()
  const searchAddon = new x.SearchAddon()
  term.loadAddon(fitAddon)
  term.loadAddon(searchAddon)
  term.loadAddon(new x.Unicode11Addon())
  term.unicode.activeVersion = '11'
  term.loadAddon(
    new x.WebLinksAddon((event, uri) => {
      if (activates(event)) openLink(event, uri)
    }),
  )
  term.loadAddon(new x.ClipboardAddon(undefined, writeOnlyClipboard()))
  term.loadAddon(new x.ImageAddon())
  if (opts.keyHandler) term.attachCustomKeyEventHandler(opts.keyHandler)
  term.open(el)

  let disposed = false
  let visible = !opts.hidden
  let webgl: InstanceType<typeof WebglAddon> | undefined

  let notifyFrame = 0
  const notify = () => {
    if (!opts.onMetrics || notifyFrame) return
    notifyFrame = requestAnimationFrame(() => {
      notifyFrame = 0
      if (!disposed) opts.onMetrics?.(metrics())
    })
  }
  const metrics = () => recorder.snapshot(liveWebglContexts)

  function releaseWebgl(): void {
    if (!webgl) return
    const addon = webgl
    webgl = undefined
    liveWebglContexts -= 1
    // Disposing the addon returns xterm to its DOM renderer.
    try {
      addon.dispose()
    } catch {
      // Already disposed by xterm after a context loss.
    }
    recorder.renderer = 'dom'
    notify()
  }

  function acquireWebgl(): void {
    if (webgl || disposed || !visible || !gpu) return
    try {
      const addon = new x.WebglAddon()
      addon.onContextLoss(() => {
        // The GPU took the context back: draw with the DOM renderer from here on.
        if (webgl === addon) releaseWebgl()
      })
      term.loadAddon(addon)
      webgl = addon
      liveWebglContexts += 1
      recorder.renderer = 'webgl'
    } catch (error) {
      // oxlint-disable-next-line no-console
      console.warn('[terminal] WebGL renderer unavailable, using the DOM renderer', error)
      recorder.renderer = 'dom'
    }
    notify()
  }

  function setGpu(next: boolean): void {
    if (next === gpu) return
    gpu = next
    if (next) acquireWebgl()
    else releaseWebgl()
  }

  /** True while `resized` resizes the terminal to the host's size. */
  let adopting = false
  /** The terminal has had the host's size at least once. */
  let adopted = false

  // The size last passed to `onResize` listeners: this view's own, never an adopted one.
  let reported: { cols: number; rows: number } | undefined
  const resizeListeners = new Set<(size: { cols: number; rows: number }) => void>()
  function reportSize(cols: number, rows: number): void {
    reported = { cols, rows }
    for (const l of resizeListeners) l({ cols, rows })
  }
  term.onResize(({ cols, rows }) => {
    if (!adopting) reportSize(cols, rows)
  })

  // Fit follows the element's size, one fit per frame.
  let fitFrame = 0
  // A count, not a flag: overlapping attaches (a session switch mid-attach) each
  // hold and release their own.
  let fitHolds = 0
  let fitWanted = false
  /**
   * The element has not held one size yet. A panel that is opening can be a few
   * pixels wide for a moment, and a fit then gives the PTY two columns: the shell
   * wraps its first prompt there, and one that does not redraw leaves it so. No
   * fit runs until the element has one size in two animation frames. A hidden page
   * gets no frames and shows no panel opening, so it does not wait.
   */
  let settling = !document.hidden
  let settleFrame = 0
  let settleSize = ''
  const settle = () => {
    settleFrame = 0
    if (disposed) return
    const size = `${el.clientWidth}x${el.clientHeight}`
    // No size yet (a hidden tab): the observer starts this again.
    if (el.clientWidth === 0 || el.clientHeight === 0) {
      settleSize = ''
      return
    }
    if (size === settleSize) {
      settling = false
      fit()
      return
    }
    settleSize = size
    settleFrame = requestAnimationFrame(settle)
  }
  const fit = () => {
    if (settling) return
    if (fitHolds > 0) {
      fitWanted = true
      return
    }
    if (disposed || el.clientWidth === 0 || el.clientHeight === 0) return
    try {
      fitAddon.fit()
      // A fit that changes nothing in xterm fires no resize. If the element
      // still fits a size other than the one last reported (the view adopted the
      // host's size meanwhile), report it: the host hands this size over when
      // the owner closes.
      const fitted = fitAddon.proposeDimensions?.()
      if (!fitted || fitted.cols !== term.cols || fitted.rows !== term.rows) return
      if (fitted.cols === reported?.cols && fitted.rows === reported.rows) return
      // The element fits the size xterm opened with: this view's own, but no change.
      if (!reported && !adopted) reported = { cols: fitted.cols, rows: fitted.rows }
      else reportSize(fitted.cols, fitted.rows)
    } catch {
      // Mid-transition sizes can throw; the next observation fits.
    }
  }
  const observer = new ResizeObserver(() => {
    if (settling) {
      if (!settleFrame) settleFrame = requestAnimationFrame(settle)
      return
    }
    if (fitFrame) cancelAnimationFrame(fitFrame)
    fitFrame = requestAnimationFrame(() => {
      fitFrame = 0
      fit()
    })
  })
  observer.observe(el)

  // Echo latency: the keydown that starts the span, and the first write after it.
  const onKeydown = (e: KeyboardEvent) => {
    if (
      e.isComposing ||
      e.key === 'Shift' ||
      e.key === 'Control' ||
      e.key === 'Alt' ||
      e.key === 'Meta'
    )
      return
    recorder.pendingKeydown = performance.now()
  }
  el.addEventListener('keydown', onKeydown, true)

  let lastDone = 0
  const sink: TerminalSink = {
    write(data, done) {
      const enqueued = performance.now()
      term.write(data, () => {
        const now = performance.now()
        // Time since the parser was last free, so a queue of writes is not counted twice.
        recorder.parse(data.length, now - Math.max(enqueued, lastDone))
        lastDone = now
        const keydown = recorder.pendingKeydown
        if (keydown !== undefined) {
          recorder.pendingKeydown = undefined
          // Output long after a key is not its echo.
          if (now - keydown < 1000)
            requestAnimationFrame(() => {
              recorder.echo(performance.now() - keydown)
              notify()
            })
        }
        notify()
        done()
      })
    },
    resized(cols, rows) {
      if (term.cols === cols && term.rows === rows) return
      // Adopting the host's size is not this view's own size: reporting it would
      // echo the PTY's size back as if it were the element's, and a view that
      // later inherits ownership would then have nothing to apply.
      adopting = true
      adopted = true
      try {
        term.resize(cols, rows)
      } finally {
        adopting = false
      }
    },
    claimSize: fit,
    holdFit(hold) {
      fitHolds = Math.max(0, fitHolds + (hold ? 1 : -1))
      if (fitHolds === 0 && fitWanted) {
        fitWanted = false
        fit()
      }
    },
    ...opts.events,
  }

  acquireWebgl()
  if (settling) settleFrame ||= requestAnimationFrame(settle)
  else fit()

  return {
    ...sink,
    term,
    get renderer() {
      return recorder.renderer
    },
    get visible() {
      return visible
    },
    onData: (listener) => term.onData(listener),
    // xterm hands binary input over as a string with one char per byte (latin1).
    onBinary: (listener) =>
      term.onBinary((data) => listener(Uint8Array.from(data, (c) => c.charCodeAt(0) & 0xff))),
    onResize(listener) {
      resizeListeners.add(listener)
      return { dispose: () => void resizeListeners.delete(listener) }
    },
    fit,
    focus: () => term.focus(),
    setTheme(theme) {
      term.options.theme = theme
    },
    setOption(key, value) {
      if (key === 'gpu') {
        setGpu(value as boolean)
        return
      }
      if (key === 'linkActivation') {
        linkActivation = value as LinkActivation
        return
      }
      ;(term.options as Record<string, unknown>)[key] = value
      if (key === 'fontSize' || key === 'fontFamily') fit()
    },
    setVisible(next) {
      if (next === visible) return
      visible = next
      if (next) {
        acquireWebgl()
        fit()
      } else {
        releaseWebgl()
      }
    },
    setGpu,
    findNext: (query, options) => searchAddon.findNext(query, options),
    findPrevious: (query, options) => searchAddon.findPrevious(query, options),
    clearSearch: () => searchAddon.clearDecorations(),
    loseWebglContext() {
      if (!webgl) return false
      // The addon's own canvas is the one with a WebGL context; `getContext`
      // returns that context when it exists.
      for (const canvas of el.querySelectorAll('canvas')) {
        const gl = canvas.getContext('webgl2') as WebGL2RenderingContext | null
        const lose = gl?.getExtension('WEBGL_lose_context')
        if (lose) {
          lose.loseContext()
          return true
        }
      }
      return false
    },
    metrics,
    dispose() {
      if (disposed) return
      releaseWebgl()
      disposed = true
      observer.disconnect()
      if (fitFrame) cancelAnimationFrame(fitFrame)
      if (settleFrame) cancelAnimationFrame(settleFrame)
      if (notifyFrame) cancelAnimationFrame(notifyFrame)
      el.removeEventListener('keydown', onKeydown, true)
      term.dispose()
    },
  }
}
