/**
 * What `workstation-cleaner setup` asks, as data, and the check of an answer.
 * The core asks for its own settings only: a plugin cannot add a question.
 *
 * The config file is the record. A question is answered once its key is in the
 * file, and writing its default there declines it.
 */

import { statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'

import { z } from 'zod'

import { ConfigSchema } from './config.ts'
import type { ConfigFile } from './config-write.ts'
import { errorText, homeFrom, realOr } from './helpers.ts'
import { expandHome } from './ignore.ts'
import { scopeProblem } from './roots.ts'

/** The settings `setup` asks for, in order, each with its wording. */
export const QUESTIONS = {
  targets: {
    ask: 'Which folders hold your code?',
    why: 'Plugins such as git, cargo and node look in these.',
  },
} as const satisfies Partial<Record<keyof typeof ConfigSchema.shape, { ask: string; why: string }>>

/** A setting `setup` asks for. */
export type QuestionKey = keyof typeof QUESTIONS

export const QUESTION_KEYS = Object.keys(QUESTIONS) as QuestionKey[]

/** The questions whose key `raw`, a config file's JSON, does not hold. */
export const unanswered = (raw: Readonly<Record<string, unknown>>): QuestionKey[] =>
  QUESTION_KEYS.filter((key) => !Object.hasOwn(raw, key))

/** What a question's setting is when the config does not set it, and what declining writes. */
export const defaultOf = (key: QuestionKey): string[] => ConfigSchema.parse({})[key]

/** What a valid answer is, as JSON Schema. */
function answerSchema(key: QuestionKey): Record<string, unknown> {
  const {
    $schema: _,
    default: __,
    ...schema
  } = z.toJSONSchema(ConfigSchema.shape[key], {
    io: 'input',
  })
  return schema
}

/** What `setup --format json` prints. */
export function questionsDocument(file: ConfigFile, warnings: readonly string[]) {
  return {
    version: 1,
    file: file.path,
    fileExists: file.text !== null,
    questions: QUESTION_KEYS.map((key) => {
      const answered = Object.hasOwn(file.raw, key)
      return {
        key,
        ...QUESTIONS[key],
        answered,
        value: answered ? file.raw[key] : defaultOf(key),
        default: defaultOf(key),
        schema: answerSchema(key),
      }
    }),
    warnings,
  }
}

/** An answer `setup` does not save. */
export class BadAnswer extends Error {
  override name = 'BadAnswer'
}

/** What a folder in an answer is read against. */
export interface Places {
  /** The home `~` stands for; called only for a path that starts with `~`. */
  expand: () => string
  /** The home folder, or '' when it is not known. */
  home: string
}

/**
 * Why `entry` cannot be saved as a folder, or null when it can: a relative
 * path would name another folder in each place a run starts.
 */
export function pathProblem(entry: string, { expand }: Pick<Places, 'expand'>): string | null {
  return isAbsolute(expandHome(entry, expand))
    ? null
    : 'it is not a full path; start it with / or ~/'
}

/** Why `entry` cannot be saved as a target, or null when it can: it must be a folder that exists, given in full. */
export function targetProblem(entry: string, places: Pick<Places, 'expand'>): string | null {
  const problem = pathProblem(entry, places)
  if (problem !== null) return problem
  // Resolved as a run does it: `..` after a link is dropped by its text, not followed.
  const path = resolve(expandHome(entry, places.expand))
  try {
    const isFolder = statSync(path, { throwIfNoEntry: false })?.isDirectory() === true
    return isFolder ? null : 'there is no such folder'
  } catch (err) {
    return `it cannot be read: ${errorText(err)}`
  }
}

/**
 * Why `setup` does not take `entry` as a target, or null when it does: what
 * {@link targetProblem} says, or that it is too wide to be meant, such as home.
 */
export const setupTargetProblem = (entry: string, places: Places): string | null =>
  targetProblem(entry, places) ??
  scopeProblem(
    resolve(expandHome(entry, places.expand)),
    places.home === '' ? homeFrom(undefined) : places.home,
  )

/** The path a run looks in for `folder`, by its real path, so every spelling of one folder gives one. */
const placeOf = (folder: string, { expand }: Pick<Places, 'expand'>): string =>
  realOr(resolve(expandHome(folder, expand)))

/** `folders` in order, each with the path it stands for; one named twice, in any spelling, is kept once. */
function byPath(folders: readonly string[], places: Pick<Places, 'expand'>) {
  const out = new Map<string, string>()
  for (const folder of folders) {
    const path = placeOf(folder, places)
    if (!out.has(path)) out.set(path, folder)
  }
  return out
}

/** One answer, checked. */
export interface Answer {
  key: QuestionKey
  value: string[]
}

/**
 * `answers`, a value per question's key, checked, a folder named twice kept once.
 *
 * @throws BadAnswer for a key that is no question, or a value that does not fit it
 */
export function checkAnswers(answers: Record<string, unknown>, places: Places): Answer[] {
  return Object.entries(answers).map(([given, value]) => {
    const key = QUESTION_KEYS.find((k) => k === given)
    if (key === undefined) {
      throw new BadAnswer(`${given} is not a question; have ${QUESTION_KEYS.join(', ')}`)
    }
    // Without its default, or a missing value would pass as one.
    const parsed = ConfigSchema.shape[key].unwrap().safeParse(value)
    if (!parsed.success) {
      const [issue] = parsed.error.issues
      throw new BadAnswer(`${[key, ...issue!.path].join('.')}: ${issue!.message}`)
    }
    for (const entry of parsed.data) {
      const problem = setupTargetProblem(entry, places)
      if (problem !== null) throw new BadAnswer(`${key}: ${entry} cannot be a target: ${problem}`)
    }
    return { key, value: [...byPath(parsed.data, places).values()] }
  })
}

/** What `setup` and `config set` say once `value` is saved at `key` in `file`. */
export const savedLine = (a: { key: string; value: unknown }, file: string): string =>
  `Saved ${a.key} = ${JSON.stringify(a.value)} to ${file}`
