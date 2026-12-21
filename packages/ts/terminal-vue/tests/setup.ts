// xterm's modules probe a canvas while loading; jsdom has none and logs
// "not implemented" for each probe. Answering null is what a browser without
// canvas does, which the modules handle.
HTMLCanvasElement.prototype.getContext = (() =>
  null) as typeof HTMLCanvasElement.prototype.getContext
