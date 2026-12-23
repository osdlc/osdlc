/**
 * View-side counters for the performance HUD: keydown to
 * echo latency, parse time per write and the active renderer.
 *
 * @experimental
 */

export type RendererKind = 'webgl' | 'dom'

/**
 * A snapshot of the view's performance counters: renderer, echo latency and parse time.
 *
 * @experimental
 */
export interface ViewMetrics {
  renderer: RendererKind
  /** Writes handed to xterm and fully parsed. */
  writes: number
  /** Bytes parsed. */
  bytes: number
  /** Parse time of the latest write, ms. */
  lastParseMs: number
  /** Mean parse time per write, ms. */
  meanParseMs: number
  /** Parse throughput over all writes, MiB/s. */
  parseMiBps: number
  /** Latest keydown to echo-painted time, ms. */
  lastEchoMs: number
  /** Median of the latest echo samples, ms. */
  echoP50Ms: number
  /** 95th percentile of the latest echo samples, ms. */
  echoP95Ms: number
  echoSamples: number
  /** Live WebGL contexts across every view on the page. */
  webglContexts: number
}

const MAX_ECHO_SAMPLES = 200

export function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0
  const i = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1))
  return sorted[i]!
}

/** Accumulates samples and renders a `ViewMetrics`. */
export class MetricsRecorder {
  renderer: RendererKind = 'dom'
  private writes = 0
  private bytes = 0
  private parseMs = 0
  private lastParseMs = 0
  private echoes: number[] = []
  private lastEchoMs = 0
  /** Set at keydown, cleared by the next write. */
  pendingKeydown: number | undefined

  parse(byteCount: number, ms: number): void {
    this.writes += 1
    this.bytes += byteCount
    this.parseMs += ms
    this.lastParseMs = ms
  }

  echo(ms: number): void {
    this.lastEchoMs = ms
    this.echoes.push(ms)
    if (this.echoes.length > MAX_ECHO_SAMPLES) this.echoes.shift()
  }

  snapshot(webglContexts: number): ViewMetrics {
    const sorted = [...this.echoes].sort((a, b) => a - b)
    return {
      renderer: this.renderer,
      writes: this.writes,
      bytes: this.bytes,
      lastParseMs: this.lastParseMs,
      meanParseMs: this.writes ? this.parseMs / this.writes : 0,
      parseMiBps: this.parseMs > 0 ? this.bytes / 1048576 / (this.parseMs / 1000) : 0,
      lastEchoMs: this.lastEchoMs,
      echoP50Ms: percentile(sorted, 0.5),
      echoP95Ms: percentile(sorted, 0.95),
      echoSamples: sorted.length,
      webglContexts,
    }
  }
}

/**
 * Where output spends its time between the transport and the parser, for
 * throughput work. Opt-in on `TerminalClient` (`instrument: true`): it
 * costs two `performance.now()` calls per frame, which the default path skips.
 *
 * @experimental
 */
export interface FlowStats {
  /** `Output` frames handed to the sink. */
  frames: number
  /** Bytes in those frames. */
  bytes: number
  /** Acks sent. */
  acks: number
  /** Most bytes that were received and not yet written out by the parser. */
  maxInFlightBytes: number
  /** Mean time from receipt to the parser finishing a frame, ms (queueing plus parsing). */
  meanWriteMs: number
  maxWriteMs: number
  /** Mean gap between consecutive frame arrivals, ms. */
  meanArrivalGapMs: number
  /** Time from the first frame arriving to the last frame being parsed, ms. */
  spanMs: number
  /** Throughput of the parsed frames over `spanMs`, MiB/s. */
  mibPerSecond: number
}

export class FlowRecorder {
  private frames = 0
  private bytes = 0
  private doneFrames = 0
  private doneBytes = 0
  private acks = 0
  private inFlight = 0
  private maxInFlight = 0
  private writeMs = 0
  private maxWriteMs = 0
  private firstArrival = 0
  private lastArrival = 0
  private lastDone = 0

  /** A frame arrived; returns the stamp to hand to `done`. */
  arrived(byteCount: number): number {
    const now = performance.now()
    if (this.frames === 0) this.firstArrival = now
    this.lastArrival = now
    this.frames += 1
    this.bytes += byteCount
    this.inFlight += byteCount
    if (this.inFlight > this.maxInFlight) this.maxInFlight = this.inFlight
    return now
  }

  /** The parser finished the frame stamped `arrivedAt`. */
  done(arrivedAt: number, byteCount: number): void {
    const now = performance.now()
    this.lastDone = now
    this.inFlight -= byteCount
    this.doneFrames += 1
    this.doneBytes += byteCount
    const ms = now - arrivedAt
    this.writeMs += ms
    if (ms > this.maxWriteMs) this.maxWriteMs = ms
  }

  acked(): void {
    this.acks += 1
  }

  snapshot(): FlowStats {
    const span = this.lastDone > this.firstArrival ? this.lastDone - this.firstArrival : 0
    return {
      frames: this.frames,
      bytes: this.bytes,
      acks: this.acks,
      maxInFlightBytes: this.maxInFlight,
      meanWriteMs: this.doneFrames ? this.writeMs / this.doneFrames : 0,
      maxWriteMs: this.maxWriteMs,
      meanArrivalGapMs:
        this.frames > 1 ? (this.lastArrival - this.firstArrival) / (this.frames - 1) : 0,
      spanMs: span,
      mibPerSecond: span > 0 ? this.doneBytes / 1048576 / (span / 1000) : 0,
    }
  }
}
