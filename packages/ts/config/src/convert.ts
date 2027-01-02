/**
 * The one-time move from an older `sdlc/sdlc.yaml` to `osdlc/project.yaml`.
 * The spec has no legacy path: no reader reads the old file or its keys. So a
 * repository is converted once, and each setting the project file no longer
 * holds is reported with the place that owns it now.
 *
 * {@link convertLegacy} works on the parsed old file and touches no disk.
 * {@link planConversion} and {@link applyConversion} do the same for a
 * repository's folders.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'

import { readParsedFile, setPath } from '@osdlc/config-layers'

import { CACHE_DIR, LOCAL_DIR, OSDLC_DIR } from './load.ts'
import { NAME, PROJECT_FILE, isMapping, projectPathProblem } from './names.ts'
import type { ConfigProblem } from './problems.ts'
import { SPEC_VERSION, checkProject } from './project.ts'

/**
 * Where a setting of the old file lives now.
 * @experimental
 */
export type LegacyHome = 'tool' | 'workstation' | 'workflow' | 'dropped' | 'unknown'

/**
 * One setting of the old file that the project file does not hold.
 * @experimental
 */
export interface NotCarried {
  /** The old key, dotted. */
  key: string
  home: LegacyHome
  /** The tool or place that owns it now, in words. */
  owner: string
}

/** Old top-level keys that the project file does not hold, and who owns each now. */
const OWNERS: Record<string, { home: LegacyHome; owner: string }> = {
  router: { home: 'tool', owner: 'agent-router' },
  routing: { home: 'tool', owner: 'agent-router' },
  pr_update: { home: 'tool', owner: 'pr-update' },
  pr_check: { home: 'tool', owner: 'the review tool' },
  pr_review: { home: 'tool', owner: 'the review tool' },
  local_ci: { home: 'tool', owner: 'custom-house, as checks' },
  verify: { home: 'tool', owner: 'custom-house, as a check' },
  quality: { home: 'tool', owner: 'custom-house, as checks' },
  customs: { home: 'tool', owner: 'custom-house' },
  lease_authority: { home: 'tool', owner: 'ref-lease' },
  log: { home: 'tool', owner: 'the agent log; where it is stored is a workstation setting' },
  mcp: { home: 'tool', owner: 'agent-install' },
  harness: { home: 'tool', owner: 'agent-install' },
  lib: { home: 'tool', owner: 'the library maintenance tool' },
  hooks: { home: 'workflow', owner: 'a workflow setting, run on a git hook; not in version 1' },
  schedules: { home: 'workflow', owner: 'a workflow setting, run on a clock; not in version 1' },
  chain: {
    home: 'workflow',
    owner: 'a workflow setting, run at a stage of the work; not in version 1',
  },
  docs: { home: 'workflow', owner: 'the docs workflow' },
  docs_site: { home: 'workflow', owner: 'the docs workflow' },
  task: { home: 'workflow', owner: 'the task workflow' },
  backlog: { home: 'workflow', owner: 'the backlog workflow' },
  notify: { home: 'workstation', owner: 'how this person is told' },
  host: { home: 'workstation', owner: 'how a session is hosted' },
  tui: { home: 'workstation', owner: 'the terminal interface' },
  usage: { home: 'workstation', owner: 'budget and cooldown' },
  runner: { home: 'workstation', owner: 'the schedule runner' },
  checkout: { home: 'workstation', owner: 'repositories.yaml' },
  paths: { home: 'workstation', owner: 'repositories.yaml' },
  repos: { home: 'workstation', owner: 'repositories.yaml' },
  knowledge: { home: 'dropped', owner: 'nothing read it' },
  issues: { home: 'dropped', owner: 'nothing read it' },
}

/** The keys under the old `orchestrator` that did not belong to the loop. */
const ORCHESTRATOR: Record<string, { home: LegacyHome; owner: string }> = {
  merge: { home: 'tool', owner: 'custom-house, as the pr:merge gate' },
  verify_claim: { home: 'tool', owner: 'custom-house, as a check' },
  pr_update: { home: 'tool', owner: 'pr-update' },
  review: { home: 'tool', owner: 'the review tool' },
  router: { home: 'tool', owner: 'the review tool' },
  target_branch: { home: 'dropped', owner: "it repeats the repository's default branch" },
}
const LOOP = { home: 'tool', owner: 'the unattended loop' } as const

/**
 * Options for {@link convertLegacy}.
 * @experimental
 */
export interface ConvertOptions {
  /** Where the records go. Default `osdlc/corpus`. */
  corpusPath?: string
}

/**
 * What {@link convertLegacy} gives.
 * @experimental
 */
export interface Converted {
  /** The new project file, as a document. */
  project: Record<string, unknown>
  /** The same, as the text of `osdlc/project.yaml`. */
  text: string
  /** The folder the old file kept its records in, from the project root. */
  recordsFrom: string
  /** Every setting the project file does not hold, in the old file's order. */
  notCarried: NotCarried[]
  /** Problems of the result under the spec; empty when the file is valid. */
  problems: ConfigProblem[]
}

const NOT_STEPS = {
  home: 'workflow',
  owner: 'not a list of steps; write it as a list of commands',
} as const

/** The steps of an old workflow that the new file can hold, and a note for each that it cannot. */
function convertSteps(name: string, steps: unknown[], notCarried: NotCarried[]): unknown[] {
  const out: unknown[] = []
  for (const [index, step] of steps.entries()) {
    if (typeof step === 'string') out.push(step)
    else if (isMapping(step) && typeof step['run'] === 'string' && Object.keys(step).length === 1) {
      out.push({ run: step['run'] })
    } else {
      notCarried.push({
        key: `workflows.${name}.${index}`,
        home: 'workflow',
        owner: 'a step with conditions or a script; write it as a command',
      })
    }
  }
  return out
}

/**
 * Turn the parsed contents of an older `sdlc.yaml` into a project file. Kept:
 * `slug`, `entities` (as `data.corpus.path`), `workflows`, `profiles`,
 * `tracker.kind` and `code_host.override` (as `tools`). Everything else is
 * listed in `notCarried` with its owner.
 * @experimental
 */
export function convertLegacy(old: Record<string, unknown>, opts: ConvertOptions = {}): Converted {
  const notCarried: NotCarried[] = []
  const project: Record<string, unknown> = { version: SPEC_VERSION }
  const workflows: Record<string, unknown> = {}
  const profiles: Record<string, unknown> = {}
  const tools: Record<string, unknown> = {}
  let recordsFrom = 'sdlc/entities'

  for (const [key, value] of Object.entries(old)) {
    if (key === 'version') continue
    if (key === 'slug' && typeof value === 'string') {
      project['slug'] = value
    } else if (key === 'entities' && typeof value === 'string') {
      recordsFrom = value
    } else if (key === 'workflows' && isMapping(value)) {
      for (const [name, entry] of Object.entries(value)) {
        if (!NAME.test(name)) {
          notCarried.push({
            key: `workflows.${name}`,
            home: 'workflow',
            owner: 'a workflow name is lowercase words joined by `-`; rename it',
          })
        } else if (Array.isArray(entry)) {
          workflows[name] = convertSteps(name, entry, notCarried)
        } else if (isMapping(entry)) {
          if (Array.isArray(entry['steps'])) {
            workflows[name] = convertSteps(name, entry['steps'], notCarried)
          } else notCarried.push({ key: `workflows.${name}`, ...NOT_STEPS })
          for (const inner of Object.keys(entry)) {
            if (inner === 'steps') continue
            notCarried.push({
              key: `workflows.${name}.${inner}`,
              home: inner === 'host' ? 'workstation' : 'workflow',
              owner:
                inner === 'host'
                  ? 'how a session is hosted'
                  : 'a setting of the tool that runs the workflow',
            })
          }
        } else notCarried.push({ key: `workflows.${name}`, ...NOT_STEPS })
      }
    } else if (key === 'profiles' && isMapping(value)) {
      for (const [name, entry] of Object.entries(value)) {
        const order = isMapping(entry) ? entry['order'] : entry
        if (NAME.test(name) && Array.isArray(order)) profiles[name] = order
        else if (NAME.test(name) && typeof order === 'string') profiles[name] = [order]
        else
          notCarried.push({
            key: `profiles.${name}`,
            home: 'unknown',
            owner: 'not a list of agent references',
          })
        if (isMapping(entry)) {
          for (const inner of Object.keys(entry)) {
            if (inner === 'order') continue
            notCarried.push({
              key: `profiles.${name}.${inner}`,
              home: inner === 'host' ? 'workstation' : 'tool',
              owner: inner === 'host' ? 'how a session is hosted' : 'agent-router',
            })
          }
        }
      }
    } else if (key === 'tracker' && isMapping(value)) {
      for (const [inner, entry] of Object.entries(value)) {
        if (inner === 'kind' && typeof entry === 'string') tools['tracker'] = entry
        else notCarried.push({ key: `tracker.${inner}`, home: 'tool', owner: 'the tracker tool' })
      }
    } else if (key === 'code_host' && isMapping(value)) {
      for (const [inner, entry] of Object.entries(value)) {
        if (inner === 'override' && typeof entry === 'string') tools['code-host'] = entry
        else if (inner === 'override' && entry === null) continue
        else notCarried.push({ key: `code_host.${inner}`, home: 'tool', owner: 'code-host' })
      }
    } else if (key === 'orchestrator' && isMapping(value)) {
      for (const inner of Object.keys(value)) {
        notCarried.push({ key: `orchestrator.${inner}`, ...(ORCHESTRATOR[inner] ?? LOOP) })
      }
    } else {
      notCarried.push({
        key,
        ...(OWNERS[key] ?? { home: 'unknown', owner: 'the spec has no place for this key' }),
      })
    }
  }

  project['data'] = { corpus: { path: opts.corpusPath ?? 'osdlc/corpus' } }
  if (Object.keys(workflows).length > 0) project['workflows'] = workflows
  if (Object.keys(profiles).length > 0) project['profiles'] = profiles
  if (Object.keys(tools).length > 0) project['tools'] = tools

  let text = ''
  for (const [key, value] of Object.entries(project)) text = setPath(text, [key], value)
  const checked = checkProject(project, { unknownTopLevel: 'reject' })
  return { project, text, recordsFrom, notCarried, problems: checked.ok ? [] : checked.problems }
}

/**
 * What converting a repository would do, before anything is written.
 * @experimental
 */
export interface ConversionPlan {
  root: string
  /** The old file, absolute. */
  from: string
  /** The new project file, absolute, and its text. */
  write: { path: string; text: string }
  /** The records folder to move, absolute, or `null` when there is none to move. */
  move: { from: string; to: string } | null
  /** Lines to add to the repository's `.gitignore`. */
  ignore: string[]
  notCarried: NotCarried[]
  /** Why the plan cannot be applied; empty when it can. */
  blockers: string[]
}

/**
 * Plan the conversion of the repository at `root`, reading `sdlc/sdlc.yaml`.
 * Nothing is written.
 * @experimental
 */
export function planConversion(root: string, opts: ConvertOptions = {}): ConversionPlan {
  const base = resolve(root)
  const from = join(base, 'sdlc', 'sdlc.yaml')
  const target = join(base, ...PROJECT_FILE.split('/'))
  const blockers: string[] = []
  const read = readParsedFile(from)
  let old: Record<string, unknown> = {}
  if (read.kind === 'absent') blockers.push(`${from} does not exist`)
  else if (read.kind !== 'ok') blockers.push(`${from}: ${read.message}`)
  else if (isMapping(read.value ?? {})) old = (read.value ?? {}) as Record<string, unknown>
  else blockers.push(`${from} is not a mapping`)
  if (existsSync(target)) blockers.push(`${target} exists already`)

  const converted = convertLegacy(old, opts)
  for (const problem of converted.problems) {
    blockers.push(`the result would not follow the spec: ${problem.path}: ${problem.message}`)
  }
  const corpus = join(base, ...(opts.corpusPath ?? 'osdlc/corpus').split('/'))
  const records = join(base, ...converted.recordsFrom.split('/'))
  const recordsProblem = projectPathProblem(converted.recordsFrom)
  const inside = (folder: string, path: string): boolean => {
    const rel = relative(folder, path)
    return rel !== '..' && !rel.startsWith(`..${sep}`)
  }
  let move: ConversionPlan['move'] = null
  if (recordsProblem !== null) {
    blockers.push(
      `\`entities: ${converted.recordsFrom}\` is not a folder of the project: ${recordsProblem}`,
    )
  } else if (existsSync(records) && inside(records, from)) {
    blockers.push(`${records} holds the old file, so it cannot be moved whole`)
  } else if (existsSync(records) && inside(records, join(base, OSDLC_DIR))) {
    blockers.push(`${records} holds ${OSDLC_DIR}/, so it cannot be moved into it`)
  } else if (existsSync(records) && records !== corpus && inside(records, corpus)) {
    blockers.push(`${corpus} is inside ${records}, so the folder cannot be moved into itself`)
  } else if (existsSync(records) && records !== corpus) {
    if (existsSync(corpus)) blockers.push(`${corpus} exists already`)
    else move = { from: records, to: corpus }
  }
  const ignoreFile = join(base, '.gitignore')
  const ignored = existsSync(ignoreFile) ? readFileSync(ignoreFile, 'utf-8').split(/\r?\n/) : []
  const ignore = [`${LOCAL_DIR}/`, `${CACHE_DIR}/`].filter(
    (line) => !ignored.includes(line) && !ignored.includes(`/${line}`),
  )
  return {
    root: base,
    from,
    write: { path: target, text: converted.text },
    move,
    ignore,
    notCarried: converted.notCarried,
    blockers,
  }
}

/**
 * Carry out a plan: move the records folder, write the project file and add
 * the ignore lines. The old file is left where it is, since the settings in
 * `notCarried` still have to move to their owners by hand. Throws, writing
 * nothing, when the plan has blockers.
 * @experimental
 */
export function applyConversion(plan: ConversionPlan): void {
  if (plan.blockers.length > 0) {
    throw new Error(`the conversion cannot be applied:\n  ${plan.blockers.join('\n  ')}`)
  }
  // The move can fail, and the file is what blocks a second run, so the move
  // goes first: a failed move leaves the repository as it was.
  if (plan.move !== null) {
    mkdirSync(dirname(plan.move.to), { recursive: true })
    renameSync(plan.move.from, plan.move.to)
  }
  mkdirSync(dirname(plan.write.path), { recursive: true })
  writeFileSync(plan.write.path, plan.write.text, { flag: 'wx' })
  if (plan.ignore.length > 0) {
    const file = join(plan.root, '.gitignore')
    const before = existsSync(file) ? readFileSync(file, 'utf-8') : ''
    const gap = before === '' || before.endsWith('\n') ? '' : '\n'
    writeFileSync(file, `${before}${gap}${plan.ignore.join('\n')}\n`)
  }
}
