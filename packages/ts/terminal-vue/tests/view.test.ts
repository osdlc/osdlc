import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTerminalView,
  webglContextCount,
  writeOnlyClipboard,
  type XtermDeps,
} from '../src/core/view.ts'

// xterm cannot draw under jsdom, so the view runs against fakes. What this
// covers is the view's own logic: renderer fallback, WebGL release, fit
// debounce, echo and parse measurement. Drawing with real xterm and real WebGL
// is not covered in this package.

class FakeTerminal {
  static last: FakeTerminal
  cols = 80
  rows = 24
  options: Record<string, unknown>
  unicode = { activeVersion: '6' }
  addons: unknown[] = []
  writes: { data: Uint8Array; cb: () => void }[] = []
  disposed = false
  keyHandler: unknown
  constructor(options: Record<string, unknown>) {
    this.options = options
    FakeTerminal.last = this
  }
  loadAddon(a: unknown) {
    this.addons.push(a)
    ;(a as { activate?: (t: unknown) => void }).activate?.(this)
  }
  open() {}
  write(data: Uint8Array, cb: () => void) {
    this.writes.push({ data, cb })
  }
  resizeListeners: ((size: { cols: number; rows: number }) => void)[] = []
  resize(c: number, r: number) {
    this.cols = c
    this.rows = r
    for (const l of this.resizeListeners) l({ cols: c, rows: r })
  }
  attachCustomKeyEventHandler(h: unknown) {
    this.keyHandler = h
  }
  onData() {
    return { dispose() {} }
  }
  binaryListeners: ((data: string) => void)[] = []
  onBinary(l: (data: string) => void) {
    this.binaryListeners.push(l)
    return { dispose() {} }
  }
  onResize(l: (size: { cols: number; rows: number }) => void) {
    this.resizeListeners.push(l)
    return { dispose() {} }
  }
  focus() {}
  dispose() {
    this.disposed = true
  }
}

let webglFails = false
class FakeWebgl {
  static instances: FakeWebgl[] = []
  disposed = false
  private lossListener: (() => void) | undefined
  constructor() {
    if (webglFails) throw new Error('no webgl2')
    FakeWebgl.instances.push(this)
  }
  onContextLoss(l: () => void) {
    this.lossListener = l
  }
  loseContext() {
    this.lossListener?.()
  }
  dispose() {
    this.disposed = true
  }
}
class FakeFit {
  fits = 0
  /** What the element fits; `fit()` resizes the terminal to it, as xterm's does. */
  proposed: { cols: number; rows: number } | undefined
  private term: FakeTerminal | undefined
  activate(t: FakeTerminal) {
    this.term = t
  }
  fit() {
    this.fits += 1
    if (this.proposed && this.term) {
      if (this.term.cols !== this.proposed.cols || this.term.rows !== this.proposed.rows)
        this.term.resize(this.proposed.cols, this.proposed.rows)
    }
  }
  proposeDimensions() {
    return this.proposed
  }
}
class Inert {}
class FakeSearch {
  queries: string[] = []
  findNext(q: string) {
    this.queries.push(q)
    return true
  }
  findPrevious() {
    return false
  }
  clearDecorations() {}
}

const deps = {
  Terminal: FakeTerminal,
  FitAddon: FakeFit,
  WebglAddon: FakeWebgl,
  SearchAddon: FakeSearch,
  Unicode11Addon: Inert,
  WebLinksAddon: Inert,
  ClipboardAddon: Inert,
  ImageAddon: Inert,
} as unknown as XtermDeps

let resizeCallbacks: (() => void)[] = []
let frames: (() => void)[] = []
let now = 0
let el: HTMLElement

const runFrames = () => {
  const due = frames
  frames = []
  for (const f of due) f()
}

beforeEach(() => {
  webglFails = false
  FakeWebgl.instances = []
  resizeCallbacks = []
  frames = []
  now = 0
  vi.stubGlobal(
    'ResizeObserver',
    class {
      constructor(cb: () => void) {
        resizeCallbacks.push(cb)
      }
      observe() {}
      disconnect() {}
    },
  )
  vi.stubGlobal('requestAnimationFrame', (f: () => void) => frames.push(f))
  vi.stubGlobal('cancelAnimationFrame', (id: number) => {
    frames[id - 1] = () => {}
  })
  vi.spyOn(performance, 'now').mockImplementation(() => now)
  el = document.createElement('div')
  Object.defineProperty(el, 'clientWidth', { value: 800 })
  Object.defineProperty(el, 'clientHeight', { value: 400 })
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

/** A view whose element has settled at its size: the first fit has run. */
const settledView: typeof createTerminalView = async (...args) => {
  const view = await createTerminalView(...args)
  runFrames()
  runFrames()
  return view
}

const fit = () => (FakeTerminal.last.addons[0] as FakeFit).fits

describe('renderer', () => {
  it('starts on WebGL and counts its context', async () => {
    const before = webglContextCount()
    const view = await createTerminalView(el, { deps })
    expect(view.renderer).toBe('webgl')
    expect(webglContextCount()).toBe(before + 1)
    view.dispose()
    expect(webglContextCount()).toBe(before)
  })

  it('falls back to the DOM renderer when WebGL cannot start', async () => {
    webglFails = true
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    const view = await createTerminalView(el, { deps })
    expect(view.renderer).toBe('dom')
    view.dispose()
  })

  it('falls back to the DOM renderer, and frees the context, after a context loss', async () => {
    const before = webglContextCount()
    const view = await createTerminalView(el, { deps })
    FakeWebgl.instances[0]!.loseContext()
    expect(view.renderer).toBe('dom')
    expect(FakeWebgl.instances[0]!.disposed).toBe(true)
    expect(webglContextCount()).toBe(before)
    view.dispose()
  })

  it('stays on the DOM renderer when gpu is off', async () => {
    const view = await createTerminalView(el, { deps, gpu: false })
    expect(view.renderer).toBe('dom')
    expect(FakeWebgl.instances).toHaveLength(0)
    view.dispose()
  })

  it('releases WebGL when hidden and takes a fresh context when shown', async () => {
    const before = webglContextCount()
    const view = await createTerminalView(el, { deps })
    view.setVisible(false)
    expect(view.renderer).toBe('dom')
    expect(webglContextCount()).toBe(before)
    expect(FakeWebgl.instances[0]!.disposed).toBe(true)
    view.setVisible(true)
    expect(view.renderer).toBe('webgl')
    expect(FakeWebgl.instances).toHaveLength(2)
    expect(webglContextCount()).toBe(before + 1)
    view.dispose()
  })

  it('turns the GPU renderer off and on again while open', async () => {
    const before = webglContextCount()
    const view = await createTerminalView(el, { deps })
    view.setGpu(false)
    expect(view.renderer).toBe('dom')
    expect(FakeWebgl.instances[0]!.disposed).toBe(true)
    expect(webglContextCount()).toBe(before)
    view.setGpu(true)
    expect(view.renderer).toBe('webgl')
    expect(webglContextCount()).toBe(before + 1)
    // A hidden view that gets the GPU back still waits until it shows.
    view.setGpu(false)
    view.setVisible(false)
    view.setGpu(true)
    expect(webglContextCount()).toBe(before)
    view.dispose()
  })

  it('opens hidden views without a context', async () => {
    const before = webglContextCount()
    const view = await createTerminalView(el, { deps, hidden: true })
    expect(webglContextCount()).toBe(before)
    view.dispose()
  })

  it('keeps many hidden views under the browser limit', async () => {
    const before = webglContextCount()
    const views = await Promise.all(
      Array.from({ length: 20 }, () => createTerminalView(el, { deps })),
    )
    for (const v of views.slice(1)) v.setVisible(false)
    expect(webglContextCount() - before).toBe(1)
    for (const v of views) v.dispose()
  })
})

describe('addons and options', () => {
  it('loads unicode 11 and the proposed-API opt-in', async () => {
    const view = await createTerminalView(el, { deps })
    expect(FakeTerminal.last.options.allowProposedApi).toBe(true)
    expect(FakeTerminal.last.unicode.activeVersion).toBe('11')
    view.dispose()
  })

  it('hands binary input (X10 mouse reports) over as raw latin1 bytes', async () => {
    const view = await createTerminalView(el, { deps })
    const got: number[][] = []
    view.onBinary((bytes) => got.push([...bytes]))
    for (const l of FakeTerminal.last.binaryListeners) l('\x1b[M \xff#')
    expect(got).toEqual([[0x1b, 0x5b, 0x4d, 0x20, 0xff, 0x23]])
    view.dispose()
  })

  it('applies macOptionIsMeta while open', async () => {
    const view = await createTerminalView(el, { deps })
    view.setOption('macOptionIsMeta', true)
    expect(FakeTerminal.last.options.macOptionIsMeta).toBe(true)
    view.dispose()
  })

  it('passes the key handler to xterm', async () => {
    const keyHandler = () => false
    const view = await createTerminalView(el, { deps, keyHandler })
    expect(FakeTerminal.last.keyHandler).toBe(keyHandler)
    view.dispose()
  })

  it('searches through the search addon', async () => {
    const view = await createTerminalView(el, { deps })
    expect(view.findNext('needle')).toBe(true)
    view.dispose()
  })

  it('applies a host resize and ignores one that changes nothing', async () => {
    const view = await createTerminalView(el, { deps })
    const resize = vi.spyOn(FakeTerminal.last, 'resize')
    view.resized?.(80, 24)
    expect(resize).not.toHaveBeenCalled()
    view.resized?.(100, 30)
    expect(resize).toHaveBeenCalledWith(100, 30)
    view.dispose()
  })
})

describe('links', () => {
  class FakeLinks {
    static handler: (event: MouseEvent, uri: string) => void
    constructor(handler: (event: MouseEvent, uri: string) => void) {
      FakeLinks.handler = handler
    }
  }
  const linkDeps = { ...deps, WebLinksAddon: FakeLinks } as unknown as XtermDeps
  const click = (init: MouseEventInit = {}) =>
    FakeLinks.handler(new MouseEvent('mouseup', init), 'https://example.com')

  it('opens a link on mod-click only by default', async () => {
    const onOpenLink = vi.fn()
    const view = await createTerminalView(el, { deps: linkDeps, onOpenLink })
    click()
    expect(onOpenLink).not.toHaveBeenCalled()
    click({ metaKey: true })
    click({ ctrlKey: true })
    expect(onOpenLink).toHaveBeenCalledTimes(2)
    view.dispose()
  })

  it('opens a link on a plain click once activation is click', async () => {
    const onOpenLink = vi.fn()
    const view = await createTerminalView(el, { deps: linkDeps, onOpenLink })
    view.setOption('linkActivation', 'click')
    click()
    expect(onOpenLink).toHaveBeenCalledTimes(1)
    view.setOption('linkActivation', 'modClick')
    click()
    expect(onOpenLink).toHaveBeenCalledTimes(1)
    view.dispose()
  })
})

describe('OSC 8 hyperlinks', () => {
  type Handler = { activate(event: MouseEvent, uri: string): void }
  const click = async (init: MouseEventInit = {}) => {
    ;(FakeTerminal.last.options.linkHandler as Handler).activate(
      new MouseEvent('mouseup', init),
      'https://example.com',
    )
    await new Promise((r) => setTimeout(r, 0))
  }

  it('follow linkActivation and go to onOpenLink, once their address is confirmed', async () => {
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(true)
    const onOpenLink = vi.fn()
    const view = await createTerminalView(el, { deps, onOpenLink })
    await click()
    expect(confirm).not.toHaveBeenCalled()
    await click({ metaKey: true })
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('https://example.com'))
    expect(onOpenLink).toHaveBeenCalledTimes(1)
    view.setOption('linkActivation', 'click')
    await click()
    expect(onOpenLink).toHaveBeenCalledTimes(2)
    confirm.mockReturnValue(false)
    await click()
    expect(onOpenLink).toHaveBeenCalledTimes(2)
    view.dispose()
  })

  it('wait for a confirm that answers with a promise, as the Tauri dialog plugin makes it', async () => {
    const confirm = vi.spyOn(window, 'confirm')
    const onOpenLink = vi.fn()
    const view = await createTerminalView(el, { deps, onOpenLink })
    confirm.mockReturnValue(Promise.resolve(false) as never)
    await click({ metaKey: true })
    expect(onOpenLink).not.toHaveBeenCalled()
    confirm.mockReturnValue(Promise.resolve(true) as never)
    await click({ metaKey: true })
    expect(onOpenLink).toHaveBeenCalledTimes(1)
    // The app does not allow the plugin's dialog: the link stays shut, and says so.
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    confirm.mockReturnValue(Promise.reject(new Error('dialog not allowed')) as never)
    await click({ metaKey: true })
    expect(onOpenLink).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalled()
    view.dispose()
  })
})

describe('live options', () => {
  it('turns WebGL off and back on when gpu changes', async () => {
    const before = webglContextCount()
    const view = await createTerminalView(el, { deps })
    view.setOption('gpu', false)
    expect(view.renderer).toBe('dom')
    expect(FakeWebgl.instances[0]!.disposed).toBe(true)
    expect(webglContextCount()).toBe(before)
    view.setOption('gpu', true)
    expect(view.renderer).toBe('webgl')
    expect(FakeWebgl.instances).toHaveLength(2)
    view.dispose()
  })

  it('applies macOptionIsMeta to xterm', async () => {
    const view = await createTerminalView(el, { deps })
    view.setOption('macOptionIsMeta', true)
    expect(FakeTerminal.last.options.macOptionIsMeta).toBe(true)
    view.dispose()
  })
})

describe('following the host size', () => {
  it('does not report the size it was told: only its own fitted size reaches onResize', async () => {
    const view = await settledView(el, { deps })
    const seen: string[] = []
    view.onResize(({ cols, rows }) => seen.push(`${cols}x${rows}`))
    // The host's size is adopted silently: echoing it would hide this view's real size.
    view.resized?.(100, 30)
    expect(FakeTerminal.last.cols).toBe(100)
    expect(seen).toEqual([])
    // Any other resize (a fit) is this view's own and is reported.
    FakeTerminal.last.resize(90, 25)
    expect(seen).toEqual(['90x25'])
    view.dispose()
  })
})

describe('reporting the fitted size', () => {
  it('reports the element size after adopting a host size that happens to equal it', async () => {
    const view = await settledView(el, { deps })
    const f = FakeTerminal.last.addons[0] as FakeFit
    const seen: string[] = []
    view.onResize(({ cols, rows }) => seen.push(`${cols}x${rows}`))
    f.proposed = { cols: 80, rows: 24 }
    view.fit()
    FakeTerminal.last.resize(80, 30)
    f.proposed = { cols: 80, rows: 24 }
    view.fit() // fits back to 80x24: reported
    expect(seen).toEqual(['80x30', '80x24'])
    // The owner sets the PTY to 100x30; this view adopts it silently.
    view.resized?.(100, 30)
    expect(seen).toEqual(['80x30', '80x24'])
    // The element grows to exactly 100x30: xterm fires no resize, yet it is reported.
    f.proposed = { cols: 100, rows: 30 }
    view.fit()
    expect(seen).toEqual(['80x30', '80x24', '100x30'])
    // The same fitted size again is not re-reported.
    view.fit()
    expect(seen).toHaveLength(3)
    view.dispose()
  })

  it('reports it too when the element fitted the size xterm opened with', async () => {
    const proposed = { cols: 80, rows: 24 }
    class Fit extends FakeFit {
      override proposed = { ...proposed }
    }
    const view = await settledView(el, {
      deps: { ...deps, FitAddon: Fit } as unknown as XtermDeps,
    })
    const seen: string[] = []
    view.onResize(({ cols, rows }) => seen.push(`${cols}x${rows}`))
    view.fit() // no change: nothing to report
    expect(seen).toEqual([])
    view.resized?.(100, 30)
    ;(FakeTerminal.last.addons[0] as FakeFit).proposed = { cols: 100, rows: 30 }
    view.fit()
    expect(seen).toEqual(['100x30'])
    view.dispose()
  })

  it('reports its first fit when that equals the size it adopted while hidden', async () => {
    const box = document.createElement('div') // no size yet: a hidden tab
    const view = await createTerminalView(box, { deps })
    const seen: string[] = []
    view.onResize(({ cols, rows }) => seen.push(`${cols}x${rows}`))
    view.resized?.(100, 30)
    Object.defineProperty(box, 'clientWidth', { value: 800 })
    Object.defineProperty(box, 'clientHeight', { value: 400 })
    ;(FakeTerminal.last.addons[0] as FakeFit).proposed = { cols: 100, rows: 30 }
    for (const cb of resizeCallbacks) cb()
    runFrames()
    runFrames()
    expect(seen).toEqual(['100x30'])
    view.dispose()
  })

  it('does not report merely because a host resize arrived', async () => {
    const view = await settledView(el, { deps })
    const f = FakeTerminal.last.addons[0] as FakeFit
    const seen: string[] = []
    view.onResize(({ cols, rows }) => seen.push(`${cols}x${rows}`))
    f.proposed = { cols: 80, rows: 24 }
    view.fit()
    FakeTerminal.last.resize(90, 24)
    f.proposed = { cols: 90, rows: 24 }
    view.fit()
    view.resized?.(100, 30)
    view.resized?.(110, 30)
    expect(seen).toEqual(['90x24'])
    view.dispose()
  })
})

describe('holding the fit', () => {
  it('counts overlapping holds: one attach releasing leaves the other held', async () => {
    const view = await settledView(el, { deps })
    const before = fit()
    view.holdFit?.(true) // first attach
    view.holdFit?.(true) // a session switch starts a second
    view.fit()
    view.holdFit?.(false) // the first attach ends
    expect(fit()).toBe(before)
    view.fit()
    expect(fit()).toBe(before)
    view.holdFit?.(false) // the second ends: the wanted fit runs once
    expect(fit()).toBe(before + 1)
    view.dispose()
  })

  it('defers a fit asked for while held, and runs it once on release', async () => {
    const view = await settledView(el, { deps })
    const before = fit()
    view.holdFit?.(true)
    view.fit()
    view.claimSize?.()
    expect(fit()).toBe(before)
    view.holdFit?.(false)
    expect(fit()).toBe(before + 1)
    view.holdFit?.(true)
    view.holdFit?.(false) // nothing was asked for: no fit
    expect(fit()).toBe(before + 1)
    view.dispose()
  })
})

describe('the first fit', () => {
  /** An element whose size the test sets, observed by the view. */
  const opening = (width: number) => {
    const box = document.createElement('div')
    const size = { width }
    Object.defineProperty(box, 'clientWidth', { get: () => size.width })
    Object.defineProperty(box, 'clientHeight', { get: () => (size.width ? 400 : 0) })
    const set = (next: number) => {
      size.width = next
      for (const cb of resizeCallbacks) cb()
    }
    return { box, set }
  }

  it('waits until an opening element holds one size, and reports only that size', async () => {
    const { box, set } = opening(20)
    const view = await createTerminalView(box, { deps })
    const f = FakeTerminal.last.addons[0] as FakeFit
    const seen: string[] = []
    view.onResize(({ cols, rows }) => seen.push(`${cols}x${rows}`))
    f.proposed = { cols: 2, rows: 24 }
    runFrames()
    // What a view asks for once attached does not get past it either.
    view.fit()
    view.claimSize?.()
    set(400)
    f.proposed = { cols: 50, rows: 24 }
    runFrames()
    expect(f.fits).toBe(0)
    set(800)
    f.proposed = { cols: 100, rows: 24 }
    runFrames()
    runFrames()
    expect(seen).toEqual(['100x24'])
    // From here on each resize is fitted in its own frame, as a divider drag needs.
    f.proposed = { cols: 90, rows: 24 }
    set(700)
    runFrames()
    expect(seen).toEqual(['100x24', '90x24'])
    view.dispose()
  })

  it('waits for an element that has no size yet, without asking for frames', async () => {
    const { box, set } = opening(0)
    const view = await createTerminalView(box, { deps })
    runFrames()
    expect(frames).toHaveLength(0)
    set(800)
    runFrames()
    runFrames()
    expect(fit()).toBe(1)
    view.dispose()
  })

  it('stays held while a snapshot is parsed, and runs once on release', async () => {
    const view = await createTerminalView(el, { deps })
    const seen: unknown[] = []
    view.onResize((size) => seen.push(size))
    ;(FakeTerminal.last.addons[0] as FakeFit).proposed = { cols: 100, rows: 24 }
    view.holdFit?.(true)
    runFrames()
    runFrames()
    expect(fit()).toBe(0)
    view.holdFit?.(false)
    expect(fit()).toBe(1)
    expect(seen).toHaveLength(1)
    view.dispose()
  })

  it('does not run after dispose', async () => {
    const view = await createTerminalView(el, { deps })
    runFrames()
    view.dispose()
    runFrames()
    expect(fit()).toBe(0)
  })

  it('does not wait in a hidden page, which gets no frames', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)
    const view = await createTerminalView(el, { deps })
    expect(fit()).toBe(1)
    view.dispose()
  })
})

describe('fit', () => {
  it('fits once at open and once per frame however many resizes arrive', async () => {
    const view = await settledView(el, { deps })
    expect(fit()).toBe(1)
    for (let i = 0; i < 5; i++) resizeCallbacks[0]!()
    expect(fit()).toBe(1)
    runFrames()
    expect(fit()).toBe(2)
    view.dispose()
  })

  it('does not fit an element with no size', async () => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true) // no first-fit wait
    const empty = document.createElement('div')
    const view = await createTerminalView(empty, { deps })
    expect(fit()).toBe(0)
    view.dispose()
  })

  it('does not fit after dispose, even for a frame already queued', async () => {
    const view = await settledView(el, { deps })
    resizeCallbacks[0]!()
    view.dispose()
    runFrames()
    expect(fit()).toBe(1)
  })
})

describe('metrics', () => {
  it('measures parse time per write from when the parser was free', async () => {
    const view = await settledView(el, { deps })
    const done = vi.fn()
    now = 100
    view.write(new Uint8Array(1000), done)
    view.write(new Uint8Array(1000), done)
    now = 110
    FakeTerminal.last.writes[0]!.cb() // first write finished 10 ms after it was queued
    now = 130
    FakeTerminal.last.writes[1]!.cb() // second waited behind it: 20 ms of its own parsing
    const m = view.metrics()
    expect(m.writes).toBe(2)
    expect(m.bytes).toBe(2000)
    expect(m.lastParseMs).toBe(20)
    expect(m.meanParseMs).toBe(15)
    expect(done).toHaveBeenCalledTimes(2)
    view.dispose()
  })

  it('measures keydown to echo painted', async () => {
    const view = await settledView(el, { deps })
    now = 1000
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    now = 1004
    view.write(new Uint8Array([0x61]), () => {})
    FakeTerminal.last.writes[0]!.cb()
    now = 1009 // the frame that paints the echo
    runFrames()
    const m = view.metrics()
    expect(m.echoSamples).toBe(1)
    expect(m.lastEchoMs).toBe(9)
    view.dispose()
  })

  it('notifies of an echo painted after the frame that reported its write', async () => {
    const seen: number[] = []
    const view = await createTerminalView(el, {
      deps,
      onMetrics: (m) => seen.push(m.echoSamples),
    })
    runFrames()
    view.write(new Uint8Array(1), () => {})
    FakeTerminal.last.writes[0]!.cb() // queues the notification
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    view.write(new Uint8Array(1), () => {})
    FakeTerminal.last.writes[1]!.cb() // the echo's frame callback runs after it
    runFrames()
    runFrames()
    expect(seen.at(-1)).toBe(1)
    view.dispose()
  })

  it('does not count a modifier press or stale output as an echo', async () => {
    const view = await settledView(el, { deps })
    now = 1000
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Shift' }))
    view.write(new Uint8Array(1), () => {})
    FakeTerminal.last.writes[0]!.cb()
    el.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }))
    now = 3000 // output two seconds later is not the echo of that key
    view.write(new Uint8Array(1), () => {})
    FakeTerminal.last.writes[1]!.cb()
    runFrames()
    expect(view.metrics().echoSamples).toBe(0)
    view.dispose()
  })

  it('reports the active renderer and coalesces notifications to one per frame', async () => {
    const seen: string[] = []
    const view = await createTerminalView(el, { deps, onMetrics: (m) => seen.push(m.renderer) })
    runFrames()
    seen.length = 0
    FakeWebgl.instances[0]!.loseContext()
    view.write(new Uint8Array(1), () => {})
    FakeTerminal.last.writes[0]!.cb()
    runFrames()
    expect(seen).toEqual(['dom'])
    view.dispose()
  })
})

describe('writeOnlyClipboard', () => {
  it('forwards OSC 52 writes but never returns clipboard contents', async () => {
    const writeText = vi.fn()
    const readText = vi.fn(async () => 'secret')
    const provider = writeOnlyClipboard({ writeText, readText })
    provider.writeText('c' as never, 'hi')
    expect(writeText).toHaveBeenCalledWith('c', 'hi')
    expect(await provider.readText('c' as never)).toBe('')
    expect(readText).not.toHaveBeenCalled()
  })
})
