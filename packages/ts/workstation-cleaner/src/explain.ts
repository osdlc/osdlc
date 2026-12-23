/**
 * Explanations: a held, refused, skipped or failed state told for a person,
 * as the web view and the report show it. The terminal keeps its one-line
 * reasons; these ride beside them in the plan and the receipt.
 *
 * A plugin gives a {@link Legend} once, per code: what the state is called,
 * what it means and what the reader can do. Each row adds its own facts as
 * `why`. The core fills an objection's explanation from its plugin's legend
 * when the plugin gave none, and keeps one on every dropped row and failed
 * step, so a receipt explains itself after the plan is gone.
 */

import { z } from 'zod'

/** One thing the reader can do; `flag` is its command-line form, when there is one. */
export interface TodoItem {
  text: string
  flag?: string | undefined
}

/** A state explained for a reader. Plain text, no markup. */
export interface Explanation {
  /** A short name: "Open in VS Code", "Commits no remote has". */
  title: string
  /** What the state means, the same for every row in it. */
  means: string
  /** Why this row is in it, with its facts. */
  why?: string | undefined
  /** What the reader can do, in order. */
  todo?: TodoItem[] | undefined
}

/** Per code, what a plugin's legend says: an explanation without a row's facts. */
export type Legend = Readonly<Record<string, Omit<Explanation, 'why'>>>

export const ExplanationSchema = z.object({
  title: z.string(),
  means: z.string(),
  why: z.string().optional(),
  todo: z.array(z.object({ text: z.string(), flag: z.string().optional() })).optional(),
})

/** An error that carries its explanation, so a failed step shows it. */
export class ExplainedError extends Error {
  override name = 'ExplainedError'
  readonly explain: Explanation
  constructor(message: string, explain: Explanation) {
    super(message)
    this.explain = explain
  }
}

/** The explanation `err` carries, if it is an {@link ExplainedError} or has the same field. */
export function explanationOf(err: unknown): Explanation | undefined {
  if (err instanceof ExplainedError) return err.explain
  if (typeof err === 'object' && err !== null && 'explain' in err) {
    const read = ExplanationSchema.safeParse((err as { explain: unknown }).explain)
    if (read.success) return read.data
  }
  return undefined
}

/**
 * `legend[code]` with `why` and, when given, more `todo` items after the
 * legend's own; undefined when the legend has no such code.
 */
export function fromLegend(
  legend: Legend | undefined,
  code: string,
  why?: string,
  todo: readonly TodoItem[] = [],
): Explanation | undefined {
  const entry = legend?.[code]
  if (entry === undefined) return undefined
  const all = [...(entry.todo ?? []), ...todo]
  return {
    title: entry.title,
    means: entry.means,
    ...(why === undefined || why === '' ? {} : { why }),
    ...(all.length === 0 ? {} : { todo: all }),
  }
}

/** `x` with more `todo` items after its own, skipping one whose flag or text it already has. */
export function withTodo(x: Explanation, more: readonly TodoItem[]): Explanation {
  const have = new Set((x.todo ?? []).map((t) => t.flag ?? t.text))
  const add = more.filter((t) => !have.has(t.flag ?? t.text))
  return add.length === 0 ? x : { ...x, todo: [...(x.todo ?? []), ...add] }
}

/** The step every "it changed, look again" state ends with. */
export const SWEEP_AGAIN: TodoItem = {
  text: 'Sweep again, so the plan shows how things are now',
  flag: 'workstation-cleaner plan',
}

/** Whether this runs on Windows, where a bare `\` in a path is a separator and not a shell escape. */
const onWindows = (): boolean =>
  (globalThis as { process?: { platform?: string } }).process?.platform === 'win32'

/**
 * `word` for advice to type in a shell: as it is when it has only characters
 * no shell reads specially (a `~` only past its start), else in single
 * quotes as a POSIX shell reads them. A `\` stays bare only on Windows: a
 * POSIX shell drops it from a bare word. Every id, path or name put into a
 * todo's `flag` goes through this.
 */
export const shellQuote = (word: string, windows: boolean = onWindows()): string =>
  (windows ? /^[\w./:@%+=,\\-][\w./:@%+=,~\\-]*$/ : /^[\w./:@%+=,-][\w./:@%+=,~-]*$/).test(word)
    ? word
    : `'${word.replace(/'/g, `'\\''`)}'`

/**
 * The words of `line` as a POSIX shell splits them, for the forms
 * {@link shellQuote} writes: plain words, single-quoted parts and a
 * backslash escape, read as a POSIX shell reads it (on Windows, as
 * shellQuote leaves a path's backslashes). Undefined
 * for anything else (a double quote, `$`, a backquote or an open quote), so
 * a caller never guesses.
 */
export function shellWords(line: string, windows: boolean = onWindows()): string[] | undefined {
  const words: string[] = []
  let word: string | undefined
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!
    if (ch === ' ') {
      if (word !== undefined) words.push(word)
      word = undefined
    } else if (ch === "'") {
      const end = line.indexOf("'", i + 1)
      if (end < 0) return undefined
      word = (word ?? '') + line.slice(i + 1, end)
      i = end
    } else if (ch === '\\' && (!windows || line[i + 1] === "'")) {
      // Outside quotes a POSIX shell takes the next character as it is and
      // drops the backslash. On Windows only the escaped quote shellQuote
      // writes is read so; any other backslash is part of a path.
      if (i + 1 >= line.length) return undefined
      word = (word ?? '') + line[i + 1]!
      i += 1
    } else if ('"$`;|&<>()'.includes(ch)) return undefined
    else word = (word ?? '') + ch
  }
  if (word !== undefined) words.push(word)
  return words
}

/**
 * `legend[key]` with this row's facts: `why`, and each `<k>` in a todo's flag
 * replaced by `fill[k]`, shell-quoted; `todo`, when given, in place of the
 * legend's. `key` must be in the legend.
 */
export function legendEntry(
  legend: Legend,
  key: string,
  why?: string,
  { fill = {}, todo }: { fill?: Readonly<Record<string, string>>; todo?: TodoItem[] } = {},
): Explanation {
  const x = fromLegend(legend, key, why)!
  // Put in by a function: in a replacement string, a `$` in a path has a meaning of its own.
  const put = (flag: string): string =>
    Object.entries(fill).reduce((f, [k, v]) => f.replaceAll(`<${k}>`, () => shellQuote(v)), flag)
  const list = todo ?? x.todo
  return list === undefined
    ? x
    : { ...x, todo: list.map((t) => (t.flag === undefined ? t : { ...t, flag: put(t.flag) })) }
}

/** What every `--allow` step says: it is one list for the whole plan. */
export const ALLOW_COVERS_ALL =
  'An --allow covers every row with that code in the plan, not only this one'

/**
 * The core's own codes, as raised by `workstation-cleaner`: objections, why
 * a row was left out (`drop:<reason>`), and why a step failed or was skipped
 * (`step:<what>`).
 */
export const CORE_LEGEND: Legend = {
  'agent-worktree': {
    title: 'A coding agent keeps it',
    means:
      'It is in, or holds, a folder where a coding agent keeps its own worktrees. The agent cleans those itself, so this tool never deletes them.',
    todo: [
      {
        text: 'Let the agent remove it. If you added this folder to agentFolders in the config yourself, take it out there',
      },
    ],
  },
  'discard-user-data': {
    title: 'Data that cannot come back',
    means:
      'Deleting it loses data that cannot be downloaded or built again, such as chat history or work no remote has. It is held for review, so it runs only when you pick it and allow the loss.',
  },
  unmeasured: {
    title: 'Idle time not measured',
    means:
      'How long it sat unused could not be measured in the time allowed, so it is not known to be idle. It may still be in use.',
    todo: [
      { text: 'Run the plan again on a quieter machine' },
      {
        text: `Or allow it, only if you know every unmeasured row is unused. ${ALLOW_COVERS_ALL}`,
        flag: '--allow unmeasured',
      },
    ],
  },
  'outside-roots': {
    title: 'Outside where its plugin may delete',
    means:
      'The folder is not inside the folders its plugin is allowed to delete in, nor inside the targets. The core never deletes outside them.',
    todo: [
      {
        text: 'See which roots the plugin has, and why any were refused',
        flag: 'workstation-cleaner plugins',
      },
      { text: 'Add the folder that holds it as a target, if it should be cleaned' },
    ],
  },
  'plugin-error': {
    title: 'A plugin could not check it',
    means:
      'A plugin failed while checking candidates, or answered something the core cannot use. Its objections are unknown, so the core refuses what it could not check. This does not mean that plugin owns the row.',
    todo: [
      { text: 'Run the survey again; a time-out may pass' },
      {
        text: 'Or leave the failing plugin out of the run. Its checks are then not made at all: what it would refuse, such as a worktree open in an editor, can then be deleted',
        flag: '--skip-plugin <name>',
      },
    ],
  },
  'owner-skipped': {
    title: 'Its plugin did not run',
    means:
      'The plugin that owns or checks it was left out of this run, so it is not deleted. It may still be there.',
  },
  'outside-home-skip': {
    title: 'Skipped: HOME is not your real home',
    means:
      'This plugin reads state outside the home folder, such as a running app or a daemon. With HOME set to another folder, what it reads would not match that folder, so it was left out.',
  },
  'held:lost': {
    title: 'Held: deleting it loses data',
    means:
      'Its plugin says deleting it loses data that cannot be downloaded or built again. It runs only when you pick it and allow the loss.',
  },
  'drop:spared': {
    title: 'Spared by name',
    means: 'A --spare entry matched it, so it was left alone.',
    todo: [{ text: 'Drop that --spare entry to include it' }],
  },
  'drop:gone': {
    title: 'Not found now',
    means:
      'No plugin proposes it now. Either it is already gone, or the id was never a candidate (for example a mistyped --pick).',
    todo: [{ text: 'Check the id against the plan; nothing else to do if it is gone' }],
  },
  'drop:blocked': {
    title: 'Blocked',
    means:
      'Something refuses it, or something it needs to go first does not run. A refusal cannot be overridden with a flag; act on its cause and sweep again.',
    todo: [SWEEP_AGAIN],
  },
  'drop:not-allowed': {
    title: 'Needs your permission',
    means:
      'A plugin protests deleting it. It runs only when the plan is made with --allow and the protest code, and that --allow covers every row with the same code.',
  },
  'drop:changed': {
    title: 'Changed since the plan',
    means:
      'It is not the same as when the plan was made: its evidence moved, it grew, or its plugin holds it now. The plan is not run against something it did not see.',
    todo: [SWEEP_AGAIN],
  },
  'drop:ignored': {
    title: 'Inside an ignored folder',
    means: 'It sits inside a folder the ignore list names, so it is left alone.',
    todo: [
      { text: 'Remove the entry from ignore in the config, or the --ignore flag, to include it' },
    ],
  },
  'drop:requires': {
    title: 'Needs another item first',
    means:
      'It needs another item deleted first, such as a folder inside it or the worktree of a branch, and that item does not run, so this one does not either.',
  },
  'drop:cycle': {
    title: 'Requirements form a loop',
    means:
      'Its requirements depend on each other in a loop, so none can go first. This is a plugin bug.',
  },
  'step:stopped': {
    title: 'Skipped: the run stopped',
    means:
      'An earlier step, or an interrupt such as Ctrl-C, stopped the whole run, so this one did not start.',
    todo: [{ text: 'Fix what stopped the run, or let it finish, then run clean again' }],
  },
  'step:requires-failed': {
    title: 'Skipped: something it needs failed',
    means:
      'It needs another item deleted first, and that delete did not complete. Nothing was deleted for it.',
    todo: [{ text: 'Fix the failed item, then run clean again' }],
  },
  'step:prepare-failed': {
    title: 'A plugin could not prepare it',
    means:
      'Before a delete, every plugin may prepare (for example archive work). One failed, so this item was not deleted.',
    todo: [{ text: 'Read the exact message, fix its cause and run clean again' }],
  },
  'step:cannot-delete': {
    title: 'Its plugin cannot delete',
    means:
      'The plugin that owns it has no way to delete. This is a plugin bug; nothing was deleted.',
  },
  'step:outside-roots': {
    title: 'Outside where its plugin may delete',
    means:
      'At delete time the folder was not inside its plugin’s roots or the targets, so the core did not delete it.',
    todo: [{ text: 'See which roots the plugin has now', flag: 'workstation-cleaner plugins' }],
  },
  'step:roots-failed': {
    title: 'Its plugin could not say where it may delete',
    means: 'The plugin’s roots failed at delete time, so the core did not delete it.',
    todo: [{ text: 'Run clean again' }],
  },
  'step:agent-worktree': {
    title: 'Now in a coding agent’s folder',
    means:
      'At delete time it was inside a folder where a coding agent keeps its worktrees, so it was not deleted.',
  },
  'step:failed': {
    title: 'The delete failed',
    means:
      'Its plugin tried and did not finish. The exact message says why; part of it may be gone.',
    todo: [{ text: 'Read the exact message, fix its cause, then sweep and clean again' }],
  },
  'step:no-longer-candidate': {
    title: 'No longer a candidate',
    means: 'Right before deleting, its plugin looked again and no longer proposes it.',
    todo: [SWEEP_AGAIN],
  },
  'step:refused-now': {
    title: 'Refused at delete time',
    means:
      'Right before deleting, its plugin looked again and something now refuses it, such as a running program.',
    todo: [{ text: 'Act on the reason, such as closing the program, and run clean again' }],
  },
  'step:unmeasured-now': {
    title: 'Idle time not measured now',
    means:
      'Right before deleting, how long it sat unused could not be measured in time, so it was not deleted.',
    todo: [
      { text: 'Run clean again later' },
      {
        text: `Or make a new plan with --allow unmeasured, only if you know every unmeasured row is unused. ${ALLOW_COVERS_ALL}`,
        flag: '--allow unmeasured',
      },
    ],
  },
  'step:in-use-now': {
    title: 'In use again',
    means:
      'Right before deleting, its plugin found it in use or changed recently, so it was not deleted.',
    todo: [SWEEP_AGAIN],
  },
  'step:not-removed': {
    title: 'The folder was not removed',
    means:
      'The removal did not finish: it ran out of time, was refused by the file system, or something wrote the folder again.',
    todo: [{ text: 'Close programs that use it, check its permissions, and run clean again' }],
  },
}

/** The core's explanation for `key` with `why` and more `todo`; `key` must be in {@link CORE_LEGEND}. */
export const core = (key: string, why?: string, todo: readonly TodoItem[] = []): Explanation =>
  fromLegend(CORE_LEGEND, key, why, todo)!
