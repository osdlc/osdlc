/**
 * One window's client for one session: attach, write the snapshot and then the
 * stream, debounce resizes, and acknowledge output as the screen consumes it.
 *
 * Flow control is the host's: it pauses the PTY above `PAUSE_ABOVE_UNACKED`
 * unacknowledged bytes on the primary attachment and resumes below
 * `RESUME_BELOW_UNACKED` (the `terminal-host` crate). The client
 * acks once per frame, from inside the sink's write callback for that frame:
 * once the parser has consumed it, never on receipt. That is what lets a slow
 * renderer push back on `cat`. One ack per frame is cheap because the host
 * coalesces output into frames (`COALESCE_DELAY`, `COALESCE_MAX_BYTES`).
 */
import type { ExitInfo, TerminalTransport, TransportAttachment } from './transport.ts'
import type { Frame } from './frame.ts'
import { FlowRecorder, type FlowStats } from './metrics.ts'

/** Resizes within this window collapse into the last one. */
export const RESIZE_DEBOUNCE_MS = 50

/**
 * What the client draws into. The xterm view implements it.
 *
 * @experimental
 */
export interface TerminalSink {
  /** Parse `data`, then call `done`. Writes are processed in call order. */
  write(data: Uint8Array, done: () => void): void
  /** Draw at the PTY's size: the attach reply's, then each `Resized` frame's. */
  resized?(cols: number, rows: number): void
  /**
   * The snapshot is being drawn at the PTY's size: hold any fit to the element
   * until `false`. A fit in between (the layout settling after mount) would
   * shrink the screen before the snapshot is parsed, and the parse would then
   * clamp it into the short screen and leave blank rows. Releasing runs a held fit.
   */
  holdFit?(hold: boolean): void
  /**
   * This client is about to own the PTY size again (it took focus or typed after
   * following another attachment's): fit to the element and report that size.
   */
  claimSize?(): void
  title?(title: string): void
  cwd?(path: string): void
  commandStarted?(): void
  commandFinished?(exit: number | null): void
  bell?(): void
  exited?(info: ExitInfo): void
}

/**
 * What a `TerminalClient` needs: the transport, the session id and the sink.
 *
 * @experimental
 */
export interface TerminalClientOptions {
  transport: TerminalTransport
  sessionId: string
  sink: TerminalSink
  resizeDebounceMs?: number
  /** Record per-frame flow timings for `flowStats()`. Off by default. */
  instrument?: boolean
  /** The socket or channel ended without a `detach`. */
  onClose?(): void
}

/**
 * One window's client for one session: attach, stream output to a sink, send input and resizes, and acknowledge output.
 *
 * @experimental
 */
export class TerminalClient {
  private attachment: TransportAttachment | undefined
  /** Frames that arrived before the snapshot was handed to the sink. */
  private early: Frame[] | undefined = []
  /** First stream offset still wanted; earlier bytes are in the snapshot already. */
  private from = 0n
  private closed = false
  private resizeTimer: ReturnType<typeof setTimeout> | undefined
  /**
   * The size the host is believed to have: the attach reply's, or the last one
   * sent. A `Resized` frame clears it (the host changed the size), so the next
   * local resize is sent.
   */
  private known: { cols: number; rows: number } | undefined
  /** Focus calls the host has not answered yet, and the size waiting for them. */
  private focusing = 0
  private heldSize: { cols: number; rows: number } | undefined
  /** A `Resized` frame set the view's size, and no input or focus has claimed it since. */
  private following = false

  private readonly debounceMs: number
  private readonly flow: FlowRecorder | undefined

  constructor(private readonly options: TerminalClientOptions) {
    this.debounceMs = options.resizeDebounceMs ?? RESIZE_DEBOUNCE_MS
    this.flow = options.instrument ? new FlowRecorder() : undefined
  }

  /** Flow timings so far; undefined unless the client was built with `instrument: true`. */
  flowStats(): FlowStats | undefined {
    return this.flow?.snapshot()
  }

  /** The attach reply (its size and exit state among them) while attached. */
  get info() {
    return this.attachment?.reply
  }

  /**
   * Attach, write the snapshot, then everything streamed since. The Tauri
   * channel can deliver a frame before the invoke's reply resolves, so frames
   * that arrive early are held until the snapshot is in the sink. A `detach`
   * before the transport answers detaches the attachment once it arrives, and
   * the attach rejects.
   *
   * The sink is left at the PTY's size: once this resolves, fit the view to its
   * element and report that size with `resize`.
   */
  async attach(): Promise<TransportAttachment['reply']> {
    const attachment = await this.options.transport.attach(this.options.sessionId, {
      onFrame: (frame) => (this.early ? this.early.push(frame) : this.handle(frame)),
      onClose: () => {
        if (!this.closed) this.options.onClose?.()
      },
    })
    // Detached while the attach was in flight: `detach` had no attachment to
    // release then, and returns early from now on, so release this one here.
    if (this.closed) {
      await attachment.detach().catch(() => {})
      throw new Error('detached during attach')
    }
    this.attachment = attachment
    this.from = BigInt(attachment.reply.seq)
    this.known = { cols: attachment.reply.cols, rows: attachment.reply.rows }
    // The snapshot is the host's screen at the PTY's size. Draw it at that size:
    // into a smaller view its blank rows would scroll the content into scrollback.
    // `write` only queues: attach resolves once the snapshot is parsed, so the
    // caller's refit (a row shrink) trims rows below the cursor instead of the
    // parser clamping a taller snapshot into an already-shrunk term.
    const sink = this.options.sink
    sink.holdFit?.(true)
    try {
      sink.resized?.(attachment.reply.cols, attachment.reply.rows)
      if (attachment.snapshot.length > 0) {
        const snapshot = attachment.snapshot
        // Not counted toward acks: the host counts only the frames it sent.
        await new Promise<void>((resolve) => sink.write(snapshot, resolve))
      }
    } finally {
      sink.holdFit?.(false)
    }
    const early = this.early!
    this.early = undefined
    for (const frame of early) this.handle(frame)
    const { exit } = attachment.reply
    // Detached while the snapshot was parsed: the sink may draw another session by now.
    if (exit && !this.closed) this.options.sink.exited?.(exit)
    return attachment.reply
  }

  private handle(frame: Frame): void {
    if (this.closed) return
    const { body } = frame
    const sink = this.options.sink
    switch (body.type) {
      case 'Output': {
        // A gap means the host dropped frames for this lagging attachment and
        // this is its resync: ESC c plus a fresh snapshot, whose seq is the
        // offset the stream resumes from rather than that of its first byte.
        // Normal frames start exactly at `from`.
        let data = body.data
        if (frame.seq > this.from) {
          this.from = frame.seq
        } else {
          const end = frame.seq + BigInt(body.data.length)
          // Bytes the attach snapshot already covers.
          if (end <= this.from) {
            // The host counted these bytes as sent, so they are acked, unwritten.
            this.attachment?.ack(body.data.length)
            return
          }
          if (frame.seq < this.from) data = body.data.subarray(Number(this.from - frame.seq))
          this.from = end
        }
        // The host counted the whole frame, so that is what is acked.
        const flow = this.flow
        const arrivedAt = flow?.arrived(body.data.length) ?? 0
        sink.write(data, () => {
          flow?.done(arrivedAt, body.data.length)
          if (!this.attachment) return
          flow?.acked()
          this.attachment.ack(body.data.length)
        })
        return
      }
      case 'Resized':
        this.known = undefined
        // This view's own size is newer and about to be sent. The host tells a new
        // owner the size it last reported: drawing at that would leave the view
        // there once the PTY has the newer one. A view that is no owner is answered
        // with the owner's size when it sends its own.
        if (this.resizeTimer !== undefined || this.heldSize) return
        this.following = true
        sink.resized?.(body.cols, body.rows)
        return
      case 'Title':
        sink.title?.(body.title)
        return
      case 'Cwd':
        sink.cwd?.(body.path)
        return
      case 'CommandStarted':
        sink.commandStarted?.()
        return
      case 'CommandFinished':
        sink.commandFinished?.(body.exit)
        return
      case 'Bell':
        sink.bell?.()
        return
      case 'Exit':
        sink.exited?.({ code: body.code, signal: body.signal })
        return
      default:
        // Client frames never come from the host.
        return
    }
  }

  /** Keystrokes and pastes, as the bytes xterm hands over (UTF-8 for a string). */
  input(data: string | Uint8Array): void {
    this.claim()
    this.attachment?.write(typeof data === 'string' ? new TextEncoder().encode(data) : data)
  }

  /**
   * The view's size changed. Sent once the resize debounce settles and the host
   * has answered any focus call, and only if it differs from the size the host
   * is believed to have.
   */
  resize(cols: number, rows: number): void {
    clearTimeout(this.resizeTimer)
    this.heldSize = undefined
    this.resizeTimer = setTimeout(() => {
      this.resizeTimer = undefined
      if (this.focusing > 0) this.heldSize = { cols, rows }
      else this.sendSize(cols, rows)
    }, this.debounceMs)
  }

  private sendSize(cols: number, rows: number): void {
    if (this.known?.cols === cols && this.known.rows === rows) return
    this.known = { cols, rows }
    this.attachment?.resize(cols, rows)
  }

  /** This view took focus: it owns the PTY size from now on. */
  async focus(): Promise<void> {
    this.claim()
    if (!this.attachment) return
    this.focusing += 1
    try {
      await this.attachment.focus()
      // A size sent just before the focus was answered with the owner's meanwhile.
      if (!this.closed) this.claim()
    } finally {
      this.focusing -= 1
      const size = this.heldSize
      if (this.focusing === 0 && size) {
        this.heldSize = undefined
        this.sendSize(size.cols, size.rows)
      }
    }
  }

  /**
   * Input and focus make the host this view's owner of the size. If the view is
   * showing another attachment's size, refit it first so the size the host
   * applies is this element's. The size must reach the host after the claim: the
   * host answers a size from a non-owner with the owner's, and tells a new owner
   * only the size it reported before. Input goes out at once, on the same stream as the size, which is
   * debounced. A focus can be a call of its own (an HTTP request beside the
   * WebSocket), so `resize` also waits for the host's answer to it.
   */
  private claim(): void {
    if (!this.following) return
    this.following = false
    this.options.sink.claimSize?.()
  }

  async detach(): Promise<void> {
    if (this.closed) return
    this.closed = true
    clearTimeout(this.resizeTimer)
    // Cleared first: the parser may still finish queued writes, and their acks
    // (or late input) must not go to an attachment that is being released.
    const attachment = this.attachment
    this.attachment = undefined
    await attachment?.detach()
  }
}
