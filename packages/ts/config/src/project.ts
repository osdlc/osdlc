/**
 * Checks a project file against the spec and gives it back in one shape.
 * Nothing here reads a disk: {@link parseProject} takes text and
 * {@link checkProject} takes the parsed document. `./load.ts` reads the files.
 */

import { parseYamlText, type ConfigSection } from '@osdlc/config-layers'
import type { z } from 'zod'

import { problemsOf } from './issues.ts'
import { LOCAL_PROJECT_FILE, PROJECT_FILE, isMapping } from './names.ts'
import type { Checked, ConfigProblem } from './problems.ts'
import { PROJECT_SECTIONS } from './sections.ts'

/**
 * The version of the spec this reader follows, which is the `version` a file
 * carries. A file with none is version 1.
 * @experimental
 */
export const SPEC_VERSION = 1

/**
 * The prefix of a top-level key that is never read and never reported.
 * @experimental
 */
export const EXTENSION_PREFIX = 'x-'

/**
 * One step of a workflow: a command, or another workflow to run.
 * @experimental
 */
export type WorkflowStep = { command: string } | { run: string }

/**
 * A workflow, in one shape: its steps, or the task it points to.
 * @experimental
 */
export type Workflow = { steps: WorkflowStep[] } | { task: string }

/**
 * The tool for a job, in one shape: the tools in order of preference, and
 * where to learn and start the first.
 * @experimental
 */
export interface ToolChoice {
  use: string[]
  docs: string | null
  skill: string | null
  command: string | null
}

/**
 * A project file, checked, with every default filled and every entry in one
 * shape.
 * @experimental
 */
export interface Project {
  version: number
  /** `null` when the file sets none; `loadProject` fills it from the folder. */
  slug: string | null
  description: string | null
  links: Record<string, string>
  data: { corpus: { path: string; elsewhere: Record<string, string> } }
  workflows: Record<string, Workflow>
  profiles: Record<string, string[]>
  tools: Record<string, ToolChoice>
}

/**
 * What {@link checkProject} gives for a file that follows the spec.
 * @experimental
 */
export interface CheckedProject {
  project: Project
  /** The value of each extra section the caller mounted, by key, defaults filled. */
  sections: Record<string, unknown>
  /** Top-level keys that no section owns and that do not start with `x-`. */
  unknownKeys: string[]
}

/**
 * Options for {@link checkProject} and {@link parseProject}.
 * @experimental
 */
export interface CheckProjectOptions {
  /** Sections a tool keeps in the project file, checked beside the spec's own. */
  sections?: readonly ConfigSection[]
  /**
   * What a top-level key that no section owns means. `report` (the default)
   * lists it in `unknownKeys`, since a tool this reader does not know may own
   * it. `reject` makes it an `unknown_key` problem, for a host that mounts
   * every section.
   */
  unknownTopLevel?: 'report' | 'reject'
}

/**
 * The problem with a document's `version`, or the version it carries.
 * @experimental
 */
export function checkVersion(doc: Record<string, unknown>): number | ConfigProblem {
  if (!Object.hasOwn(doc, 'version')) return 1
  const version = doc['version']
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 1) {
    return {
      kind: 'unsupported_version',
      path: 'version',
      message: '`version` is a whole number of at least 1',
    }
  }
  if (version > SPEC_VERSION) {
    return {
      kind: 'unsupported_version',
      path: 'version',
      message: `version ${version} is newer than this reader, which follows version ${SPEC_VERSION}`,
    }
  }
  return version
}

/** The faults between workflows: a step that runs a workflow that is missing, or a loop. */
function workflowProblems(workflows: Record<string, Workflow>): ConfigProblem[] {
  const out: ConfigProblem[] = []
  const runs = (name: string): { target: string; index: number }[] => {
    const workflow = workflows[name]
    if (workflow === undefined || !('steps' in workflow)) return []
    return workflow.steps.flatMap((s, index) => ('run' in s ? [{ target: s.run, index }] : []))
  }
  for (const name of Object.keys(workflows)) {
    for (const { target, index } of runs(name)) {
      if (!Object.hasOwn(workflows, target)) {
        out.push({
          kind: 'unknown_workflow',
          path: `workflows.${name}.${index}.run`,
          message: `no workflow is named ${target}`,
        })
      }
    }
  }
  if (out.length > 0) return out
  // Depth first from each workflow in file order, following `run` steps in
  // step order. Only the first loop found is reported, at the workflow of the
  // loop that the search reached first.
  const done = new Set<string>()
  for (const start of Object.keys(workflows)) {
    const trail: string[] = []
    const visit = (name: string): string[] | null => {
      const at = trail.indexOf(name)
      if (at !== -1) return [...trail.slice(at), name]
      if (done.has(name)) return null
      trail.push(name)
      for (const { target } of runs(name)) {
        const loop = visit(target)
        if (loop !== null) return loop
      }
      trail.pop()
      done.add(name)
      return null
    }
    const loop = visit(start)
    if (loop !== null) {
      out.push({
        kind: 'workflow_cycle',
        path: `workflows.${loop[0]}`,
        message: `workflows run each other in a loop: ${loop.join(' -> ')}`,
      })
      return out
    }
  }
  return out
}

/** The maps of the project file whose keys are names, as paths from the top. */
const NAMED_MAPS = ['links', 'workflows', 'profiles', 'tools', 'data.corpus.elsewhere']

/**
 * A key named `__proto__` in one of a section's maps of names. The schema
 * library skips that key, so it is reported here: it is a key like any other,
 * and it is not a name.
 */
function protoKeys(section: string, value: unknown): ConfigProblem[] {
  const out: ConfigProblem[] = []
  for (const path of NAMED_MAPS) {
    const [top, ...rest] = path.split('.')
    if (top !== section) continue
    let at = value
    for (const key of rest) at = isMapping(at) && Object.hasOwn(at, key) ? at[key] : undefined
    if (isMapping(at) && Object.hasOwn(at, '__proto__')) {
      out.push({
        kind: 'invalid_name',
        path: `${path}.__proto__`,
        message: 'a name is lowercase words joined by `-`',
      })
    }
  }
  return out
}

type Parsed = {
  [S in (typeof PROJECT_SECTIONS)[number] as S['key']]: z.output<S['schema']>
}

function shape(version: number, parsed: Parsed): Project {
  const workflows: Record<string, Workflow> = {}
  for (const [name, value] of Object.entries(parsed.workflows)) {
    workflows[name] = Array.isArray(value)
      ? { steps: value.map((s) => (typeof s === 'string' ? { command: s } : { run: s.run })) }
      : { task: value.task }
  }
  const tools: Record<string, ToolChoice> = {}
  for (const [job, value] of Object.entries(parsed.tools)) {
    const entry = typeof value === 'string' || Array.isArray(value) ? { use: value } : value
    const rest = 'docs' in entry || 'skill' in entry || 'command' in entry ? entry : {}
    const more = rest as { docs?: string; skill?: string; command?: string }
    tools[job] = {
      use: typeof entry.use === 'string' ? [entry.use] : [...entry.use],
      docs: more.docs ?? null,
      skill: more.skill ?? null,
      command: more.command ?? null,
    }
  }
  return {
    version,
    slug: parsed.slug ?? null,
    description: parsed.description ?? null,
    links: { ...parsed.links },
    data: {
      corpus: { path: parsed.data.corpus.path, elsewhere: { ...parsed.data.corpus.elsewhere } },
    },
    workflows,
    profiles: Object.fromEntries(Object.entries(parsed.profiles).map(([k, v]) => [k, [...v]])),
    tools,
  }
}

/**
 * Check a parsed project file. `doc` is what the YAML reads as: `null` for an
 * empty file, which is a valid project.
 * @experimental
 */
export function checkProject(
  doc: unknown,
  opts: CheckProjectOptions = {},
): Checked<CheckedProject> {
  const raw = doc ?? {}
  if (!isMapping(raw)) {
    return {
      ok: false,
      problems: [
        { kind: 'not_mapping', path: '(root)', message: 'the file must be a mapping of keys' },
      ],
    }
  }
  const problems: ConfigProblem[] = []
  const version = checkVersion(raw)
  if (typeof version !== 'number') problems.push(version)

  const extra = opts.sections ?? []
  const owned = new Set<string>(['version'])
  const values: Record<string, unknown> = {}
  for (const section of [...PROJECT_SECTIONS, ...extra]) {
    owned.add(section.key)
    const own = Object.hasOwn(raw, section.key) ? raw[section.key] : undefined
    const result = section.schema.safeParse(own)
    if (result.success) values[section.key] = result.data
    else problems.push(...problemsOf([section.key], result.error.issues))
    problems.push(...protoKeys(section.key, own))
  }

  const unknownKeys: string[] = []
  for (const key of Object.keys(raw)) {
    if (owned.has(key) || key.startsWith(EXTENSION_PREFIX)) continue
    if (opts.unknownTopLevel === 'reject') {
      problems.push({
        kind: 'unknown_key',
        path: key,
        message: 'no section owns this key; a key for notes starts with `x-`',
      })
    } else unknownKeys.push(key)
  }

  if (problems.length > 0) return { ok: false, problems }
  const project = shape(typeof version === 'number' ? version : 1, values as unknown as Parsed)
  const between = workflowProblems(project.workflows)
  if (between.length > 0) return { ok: false, problems: between }
  const sections = Object.fromEntries(extra.map((s) => [s.key, values[s.key]]))
  return { ok: true, value: { project, sections, unknownKeys } }
}

/**
 * `over` merged onto `base`, by the spec's rule: where both hold a mapping
 * the two merge key by key, and any other value of `over` replaces the
 * base's. A list is replaced whole.
 */
function mergeOver(
  base: Record<string, unknown>,
  over: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = { ...base }
  for (const [key, value] of Object.entries(over)) {
    // Own keys only, and defined, not assigned: a key named `__proto__` is a
    // key like any other, and must not become the mapping's prototype.
    const under = Object.hasOwn(out, key) ? out[key] : undefined
    Object.defineProperty(out, key, {
      value: isMapping(under) && isMapping(value) ? mergeOver(under, value) : value,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return out
}

/**
 * Check a parsed project file with one person's file merged over it.
 * `personal` is `null` when there is none.
 *
 * The personal file carries its own `version`. It cannot change what the
 * project is: `slug`, `description`, `links`, `data`, or a mounted section
 * that does not allow the `local` layer, is a `local_not_allowed` problem in
 * it. A key no section here owns is treated as it is in the project file.
 * The personal file's own problems are reported before the merged result is
 * checked.
 * @experimental
 */
export function checkProjectWithPersonal(
  project: Record<string, unknown>,
  personal: Record<string, unknown> | null,
  opts: CheckProjectOptions & { names?: { project: string; personal: string } } = {},
): Checked<CheckedProject> {
  if (personal === null) return checkProject(project, opts)
  const names = opts.names ?? { project: PROJECT_FILE, personal: LOCAL_PROJECT_FILE }
  const problems: ConfigProblem[] = []
  const version = checkVersion(personal)
  if (typeof version !== 'number') {
    problems.push({ ...version, message: `${names.personal}: ${version.message}` })
  }
  const projectOnly = new Set(
    [...PROJECT_SECTIONS, ...(opts.sections ?? [])]
      .filter((s) => !s.meta.layers.includes('local'))
      .map((s) => s.key),
  )
  for (const key of Object.keys(personal)) {
    if (!projectOnly.has(key)) continue
    problems.push({
      kind: 'local_not_allowed',
      path: key,
      message: `${names.personal} cannot set this key; set it in ${names.project}`,
    })
  }
  if (problems.length > 0) return { ok: false, problems }
  const { version: _personal, ...overlay } = personal
  return checkProject(mergeOver(project, overlay), opts)
}

/**
 * Parse text as YAML, by the rules of `@osdlc/config-layers`, or give the
 * `yaml` problem.
 * @experimental
 */
export function parseConfigText(text: string): Checked<unknown> {
  try {
    return { ok: true, value: parseYamlText(text) }
  } catch (e) {
    return {
      ok: false,
      problems: [{ kind: 'yaml', path: '(root)', message: (e as Error).message }],
    }
  }
}

/**
 * Check the text of a project file.
 * @experimental
 */
export function parseProject(
  text: string,
  opts: CheckProjectOptions = {},
): Checked<CheckedProject> {
  const doc = parseConfigText(text)
  return doc.ok ? checkProject(doc.value, opts) : doc
}

/**
 * The tool a project uses for a job, or `null` when it declares none.
 * @experimental
 */
export function toolFor(project: Project, job: string): ToolChoice | null {
  return Object.hasOwn(project.tools, job) ? (project.tools[job] ?? null) : null
}

/**
 * One thing to run: a command, or a task for the project's task runner.
 * @experimental
 */
export type PlanStep = { command: string } | { task: string }

/**
 * What a workflow runs, in order, with each `run` step replaced by the plan
 * of the workflow it names. `null` when the project has no such workflow.
 * @experimental
 */
export function workflowPlan(project: Project, name: string): PlanStep[] | null {
  const workflow = Object.hasOwn(project.workflows, name) ? project.workflows[name] : undefined
  if (workflow === undefined) return null
  if ('task' in workflow) return [{ task: workflow.task }]
  return workflow.steps.flatMap((step) =>
    'command' in step ? [{ command: step.command }] : (workflowPlan(project, step.run) ?? []),
  )
}
