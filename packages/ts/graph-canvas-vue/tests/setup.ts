// jsdom has no ResizeObserver and no 2D canvas context. The component observes
// its container, and the palette rasterises tokens through a 1x1 canvas; a null
// context keeps every colour on the validated literal fallback.
;(globalThis as any).ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
}
HTMLCanvasElement.prototype.getContext = (() => null) as any
