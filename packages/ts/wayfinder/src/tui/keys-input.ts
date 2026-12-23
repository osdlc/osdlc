/**
 * Turning what the terminal sends into keys.
 *
 * One read can hold several keys: a paste, a fast key repeat, or an arrow
 * followed by typed text. Each escape sequence is one key, and every other
 * character is a key of its own.
 */

/**
 * Split one read from a raw-mode terminal into keys.
 *
 * - `ESC [` then parameter bytes, then a final byte from `@` to `~`, is one key
 *   (`ESC [ A`, `ESC [ 1 ; 2 A`, `ESC [ 5 ~`).
 * - `ESC [ [` and one more character is one key: the function keys of a Linux
 *   console (`ESC [ [ A` is F1).
 * - `ESC O` and one more character is one key (`ESC O H` from some terminals).
 * - `ESC` followed by another character is that character with Alt, one key.
 * - `ESC` before a sequence that starts with `ESC [` or `ESC O` is that sequence
 *   with Alt, one key (`ESC ESC [ A` from some terminals is Alt+Up).
 * - `ESC` at the end of the read, or before any other `ESC`, is the Escape key.
 * - Anything else is one key per code point, so a paste becomes typed text.
 *
 * A sequence cut off at the end of `chunk` is one key as it stands.
 * {@link createKeyReader} holds it back until the rest arrives.
 */
export function splitKeys(chunk: string): string[] {
  const keys: string[] = []
  let i = 0
  while (i < chunk.length) {
    // Alt before a whole sequence: the sequence is read as usual, and the key starts here.
    const start = i
    if (/^\x1b\x1b[[O]/.test(chunk.slice(i, i + 3))) i += 1
    if (chunk[i] !== '\x1b') {
      const ch = String.fromCodePoint(chunk.codePointAt(i)!)
      keys.push(ch)
      i += ch.length
      continue
    }
    const next = chunk[i + 1]
    if (next === undefined || next === '\x1b') {
      keys.push('\x1b')
      i += 1
      continue
    }
    if (next === '[') {
      let j = i + 2
      // Parameter and intermediate bytes, 0x20-0x3f.
      while (j < chunk.length && chunk.charCodeAt(j) >= 0x20 && chunk.charCodeAt(j) <= 0x3f) j++
      const final = chunk.charCodeAt(j)
      let end = final >= 0x40 && final <= 0x7e ? j + 1 : j
      if (chunk.startsWith('[[', i + 1)) end = Math.min(chunk.length, i + 4)
      keys.push(chunk.slice(start, end))
      i = end
      continue
    }
    if (next === 'O') {
      const end = Math.min(chunk.length, i + 3)
      keys.push(chunk.slice(start, end))
      i = end
      continue
    }
    const alt = String.fromCodePoint(chunk.codePointAt(i + 1)!)
    keys.push(`\x1b${alt}`)
    i += 1 + alt.length
  }
  return keys
}

/**
 * How long an escape sequence cut off at the end of a read waits for the
 * rest, in ms. The Escape key sends the first byte of every sequence, so it
 * waits this long too.
 */
export const ESCAPE_WAIT_MS = 50

/** An escape sequence that starts but does not end, at the end of a read. */
// eslint-disable-next-line no-control-regex
const CUT_OFF = /\x1b(?:\x1b)?(?:\[\[?|\[[\x20-\x3f]+|O)?$/

/** Joins the reads of a terminal, so a sequence split between two is one key. */
export interface KeyReader {
  /** One read. */
  push(chunk: string): void
  /** Drop what is held back; nothing is passed on after this. */
  stop(): void
}

/**
 * Pass each read on to `feed`, keeping back a sequence cut off at its end
 * until the next read or for {@link ESCAPE_WAIT_MS}. A read can end inside a
 * sequence over a slow connection. Its first byte alone would be the Escape
 * key, which quits. A control character is never the rest of a sequence, so a
 * lone `ESC` before one is the Escape key at once.
 */
export function createKeyReader(feed: (chunk: string) => void): KeyReader {
  let held = ''
  let timer: NodeJS.Timeout | undefined
  let check: NodeJS.Immediate | undefined
  const release = (): void => {
    const rest = held
    held = ''
    feed(rest)
  }
  return {
    push(chunk) {
      clearTimeout(timer)
      clearImmediate(check)
      // eslint-disable-next-line no-control-regex
      if (/^\x1b+$/.test(held) && /^[\x00-\x1a\x1c-\x1f\x7f]/.test(chunk)) release()
      const text = held + chunk
      held = CUT_OFF.exec(text)?.[0] ?? ''
      if (held !== '') {
        // After a stall the rest can be waiting to be read. Node runs timers
        // before it reads, and immediates after, so this looks once more.
        timer = setTimeout(() => {
          check = setImmediate(release)
        }, ESCAPE_WAIT_MS)
      }
      const whole = text.slice(0, text.length - held.length)
      if (whole !== '') feed(whole)
    },
    stop() {
      clearTimeout(timer)
      clearImmediate(check)
      held = ''
    },
  }
}

/** The names the key handler matches on, for the keys that have several encodings. */
export type NamedKey = 'up' | 'down' | 'pageUp' | 'pageDown' | 'home' | 'end' | 'shiftTab'

const NAMED: Record<string, NamedKey> = {
  '\x1b[A': 'up',
  '\x1bOA': 'up',
  '\x1b[B': 'down',
  '\x1bOB': 'down',
  '\x1b[5~': 'pageUp',
  '\x1b[6~': 'pageDown',
  '\x1b[H': 'home',
  '\x1bOH': 'home',
  '\x1b[1~': 'home',
  '\x1b[7~': 'home',
  '\x1b[F': 'end',
  '\x1bOF': 'end',
  '\x1b[4~': 'end',
  '\x1b[8~': 'end',
  '\x1b[Z': 'shiftTab',
}

/** The name of a key with several encodings, or undefined. */
export function namedKey(key: string): NamedKey | undefined {
  return NAMED[key]
}

/** Whether `key` is typed text: one printable character, not a control or a sequence. */
export function isText(key: string): boolean {
  if (key.length === 0 || key.startsWith('\x1b')) return false
  const code = key.codePointAt(0)!
  return code >= 0x20 && code !== 0x7f && !(code >= 0x80 && code <= 0x9f)
}

const characters = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** `text` without its last character, as a person counts: a joined emoji or a letter with its accent is one. */
export function dropLast(text: string): string {
  return text.slice(0, [...characters.segment(text)].at(-1)?.index ?? 0)
}
