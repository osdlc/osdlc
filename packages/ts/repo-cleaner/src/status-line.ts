/**
 * One self-overwriting line on stderr saying what a run is doing, for a
 * terminal, or plain lines where stderr is not one. The sweep is synchronous,
 * so the line moves between steps and between the items of a long step, not
 * on a timer.
 */

import { homedir } from 'node:os'

import { fitWidth, stripControls } from '@osdlc/ux'

import type { Step } from './receipt.ts'
import type { SweepProgress } from './types.ts'

const STEP_TEXT: Record<SweepProgress['step'], string> = {
  discover: 'reading the repository',
  fetch: 'fetching',
  prs: 'listing pull requests (gh)',
  worktree: 'checking worktrees',
  branch: 'checking local branches',
  remote: 'checking remote branches',
  size: 'measuring worktrees',
}

/** `~/x` for a path under the home directory. */
function tilde(path: string, home: string): string {
  return path === home ? '~' : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path
}

/** A bar `width` cells wide, filled for `done` of `total`, e.g. `█████░░░░░`. */
export function progressBar(done: number, total: number, width = 20): string {
  const filled = total <= 0 ? width : Math.min(width, Math.round((done / total) * width))
  return '█'.repeat(filled) + '░'.repeat(width - filled)
}

/**
 * A sweep step as one line, e.g. `[2/5] checking remote branches ████░░░░ 37/427 · ~/work/api`.
 * The path goes last, so a line cut to the terminal's width loses its tail first.
 * With `bar: false`, no bar and no count: one line for the whole step.
 */
export function describeSweep(
  p: SweepProgress,
  home: string = homedir(),
  { bar = true }: { bar?: boolean } = {},
): string {
  const where = p.of > 1 ? `[${p.index}/${p.of}] ` : ''
  const count =
    !bar || p.done === undefined || p.total === undefined
      ? ''
      : ` ${progressBar(p.done, p.total)} ${p.done + 1}/${p.total}`
  const text =
    p.step === 'prs' && p.tool !== undefined
      ? `listing pull requests (${p.tool})`
      : STEP_TEXT[p.step]
  return `${where}${text}${count} · ${tilde(p.repo, home)}`
}

/**
 * A run's step as one line, e.g. `deleting ██████░░░░ 3/7: delete-remote remote:origin/feat/x`.
 * With `bar: false`, no bar.
 */
export function describeStep(
  index: number,
  total: number,
  step: Step,
  { bar = true }: { bar?: boolean } = {},
): string {
  const drawn = bar ? `${progressBar(index, total)} ` : ''
  return `deleting ${drawn}${index + 1}/${total}: ${step.action} ${step.row}`
}

export interface StatusLine {
  /** Replace the line with `text`. */
  update(text: string): void
  /** Show a sweep's progress, after `prefix` (such as `re-checking `). */
  sweep(p: SweepProgress, prefix?: string): void
  /** Show a run's step `index` of `total`. */
  step(index: number, total: number, step: Step): void
  /** Erase the line, so other output starts on a clean row. Idempotent. */
  clear(): void
}

/** A line drawn with `\r` and erase-line, controls stripped, cut to `columns() - 1` display columns so it never wraps. */
export function statusLine(write: (text: string) => void, columns: () => number): StatusLine {
  let shown = false
  const line: StatusLine = {
    sweep: (p, prefix = '') => line.update(prefix + describeSweep(p)),
    step: (index, total, step) => line.update(describeStep(index, total, step)),
    update(text) {
      // Paths come off the disk: a name holding an escape or a newline must not
      // reach the terminal, and a wide character must not wrap the line.
      const width = Math.max(10, columns() - 1)
      write(`\r\x1b[2K${fitWidth(stripControls(text), width)}`)
      shown = true
    },
    clear() {
      if (!shown) return
      write('\r\x1b[2K')
      shown = false
    },
  }
  return line
}

/**
 * Progress as plain lines, for a stderr that is not a terminal: a log file,
 * CI, an agent. A sweep's lines have no bar and no count of rows, and a line
 * is written only when it differs from the one before, so a sweep writes one
 * as it starts each repository and each step in it, and a long silence points
 * at the step and repository it is waiting on. `clear` writes nothing.
 */
export function progressLines(write: (text: string) => void): StatusLine {
  let last: string | null = null
  const lines: StatusLine = {
    sweep: (p, prefix = '') => lines.update(prefix + describeSweep(p, homedir(), { bar: false })),
    step: (index, total, step) => lines.update(describeStep(index, total, step, { bar: false })),
    update(text) {
      const line = stripControls(text)
      if (line === last) return
      write(`${line}\n`)
      last = line
    },
    clear() {},
  }
  return lines
}
