/**
 * Finds and reads the files on disk: the project file with its personal
 * overlay, and the portfolio file. File finding, reading and merging are
 * `@osdlc/config-layers`; the checks are `./project.ts` and `./portfolio.ts`.
 */

import { existsSync, statSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'

import {
  ConfigInvalidError,
  readParsedFile,
  resolveConfigFile,
  type ConfigFileSpec,
} from '@osdlc/config-layers'

import { NAME, isMapping } from './names.ts'
import { checkPortfolio, type Portfolio } from './portfolio.ts'
import { ConfigProblemsError, type ConfigProblem } from './problems.ts'
import { checkProjectWithPersonal, type CheckProjectOptions, type Project } from './project.ts'

/**
 * The folder, under a project root, that holds the osdlc files.
 * @experimental
 */
export const OSDLC_DIR = 'osdlc'
/**
 * The project file, from the project root.
 * @experimental
 */
export const PROJECT_FILE = 'osdlc/project.yaml'
/**
 * One person's settings for one project, from the project root. Not committed.
 * @experimental
 */
export const LOCAL_PROJECT_FILE = 'osdlc/.local/project.yaml'
/**
 * The portfolio file, from the root of the repository that manages others.
 * @experimental
 */
export const PORTFOLIO_FILE = 'osdlc/portfolio.yaml'
/**
 * The committed scan of what exists in the project, from the project root.
 * Version 1 of the spec fixes its place and leaves its contents to a later
 * version.
 * @experimental
 */
export const SCAN_FILE = 'osdlc/project.scan.yaml'
/**
 * The folder for things that can be made again, from the project root. Not
 * committed, and safe to delete whole.
 * @experimental
 */
export const CACHE_DIR = 'osdlc/.cache'
/**
 * The folder for one person's files, from the project root. Not committed.
 * @experimental
 */
export const LOCAL_DIR = 'osdlc/.local'
/**
 * The variable that names another project file to read in place of the
 * default pair.
 * @experimental
 */
export const PROJECT_FILE_ENV = 'OSDLC_PROJECT_FILE'

const FILE: ConfigFileSpec = {
  name: PROJECT_FILE,
  envVar: PROJECT_FILE_ENV,
  localName: LOCAL_PROJECT_FILE,
}

/**
 * The nearest folder, from `start` upward, that holds `osdlc/project.yaml`,
 * or `null` when none does. A project inside another project is its own
 * project, so the nearest one wins.
 * @experimental
 */
export function findProjectRoot(start: string): string | null {
  let dir = resolve(start)
  for (;;) {
    const file = join(dir, PROJECT_FILE)
    if (existsSync(file) && statSync(file).isFile()) return dir
    const parent = dirname(dir)
    if (parent === dir) return null
    dir = parent
  }
}

/**
 * The slug a project has when its file sets none: the folder's name in
 * lowercase, with each run of other characters turned into one `-` and the
 * ends trimmed. `null` when that is not a name, such as a folder named `42`.
 * @experimental
 */
export function slugFromFolder(folder: string): string | null {
  const slug = folder
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
  return NAME.test(slug) ? slug : null
}

/**
 * A path of the project file, from the project root, as a path on this disk.
 * @experimental
 */
export function resolveProjectPath(projectRoot: string, path: string): string {
  return join(resolve(projectRoot), ...path.split('/'))
}

/**
 * Options for {@link loadProject}.
 * @experimental
 */
export interface LoadProjectOptions extends CheckProjectOptions {
  /** The environment `OSDLC_PROJECT_FILE` is read from. Default `process.env`. */
  env?: Record<string, string | undefined>
  /** What a relative `OSDLC_PROJECT_FILE` resolves against. Default the startup folder. */
  cwd?: string
}

/**
 * A project read from disk.
 * @experimental
 */
export interface LoadedProject {
  /** The project root, absolute. */
  root: string
  /** The two files, absolute, whether or not they exist. */
  files: { project: string; local: string }
  /** The project, with `slug` filled from the folder when the file sets none. */
  project: Project
  /** The corpus folder, absolute. */
  corpusPath: string
  /** The value of each extra section the caller mounted, by key. */
  sections: Record<string, unknown>
  /** Top-level keys that no section owns and that do not start with `x-`. */
  unknownKeys: string[]
}

type Layer = { path: string; data: Record<string, unknown> | null; problems: ConfigProblem[] }

/** `path` as a person reads it: from `root` when it is inside, else whole. */
function shown(root: string, path: string): string {
  const rel = relative(root, path)
  return rel === '' || rel.startsWith(`..${sep}`) || rel === '..' ? path : rel.split(sep).join('/')
}

function readLayer(root: string, path: string): Layer {
  const read = readParsedFile(path)
  const fail = (kind: ConfigProblem['kind'], message: string): Layer => ({
    path,
    data: null,
    problems: [{ kind, path: '(root)', message: `${shown(root, path)}: ${message}` }],
  })
  if (read.kind === 'absent') return { path, data: null, problems: [] }
  if (read.kind === 'unreadable') return fail('unreadable', read.message)
  if (read.kind === 'unparsable') return fail('yaml', read.message)
  const value = read.value ?? {}
  if (!isMapping(value)) return fail('not_mapping', 'the file must be a mapping of keys')
  return { path, data: value, problems: [] }
}

/**
 * Read the project at `projectRoot`: `osdlc/project.yaml` with the personal
 * file `osdlc/.local/project.yaml` merged over it, checked against the spec.
 * Neither file present is a valid project with every default.
 *
 * The personal file cannot change what the project is: `slug`,
 * `description`, `links`, `data`, or a mounted section that does not allow
 * the `local` layer, is a `local_not_allowed` problem in it. A key no section
 * here owns is treated as it is in the project file: listed in `unknownKeys`,
 * or refused under `unknownTopLevel: 'reject'`.
 *
 * Throws {@link ConfigProblemsError} when a file has problems, and when
 * `OSDLC_PROJECT_FILE` names a file that is not there.
 * @experimental
 */
export function loadProject(projectRoot: string, opts: LoadProjectOptions = {}): LoadedProject {
  const root = resolve(projectRoot)
  let files: { project: string; local: string }
  try {
    files = resolveConfigFile(root, {
      ...FILE,
      ...(opts.env === undefined ? {} : { env: opts.env }),
      ...(opts.cwd === undefined ? {} : { cwd: opts.cwd }),
    })
  } catch (e) {
    if (!(e instanceof ConfigInvalidError)) throw e
    throw new ConfigProblemsError([], [{ kind: 'unreadable', path: '(root)', message: e.message }])
  }
  const project = readLayer(root, files.project)
  const local = readLayer(root, files.local)
  const problems = [...project.problems, ...local.problems]
  const localUsed = local.data !== null || local.problems.length > 0
  const used = [files.project, ...(localUsed ? [files.local] : [])]
  if (problems.length > 0) throw new ConfigProblemsError(used, problems)

  const checked = checkProjectWithPersonal(project.data ?? {}, local.data, {
    ...opts,
    names: { project: shown(root, files.project), personal: shown(root, files.local) },
  })
  if (!checked.ok) throw new ConfigProblemsError(used, checked.problems)
  const value = checked.value
  const slug = value.project.slug ?? slugFromFolder(basename(root))
  return {
    root,
    files: { project: files.project, local: files.local },
    project: { ...value.project, slug },
    corpusPath: resolveProjectPath(root, value.project.data.corpus.path),
    sections: value.sections,
    unknownKeys: value.unknownKeys,
  }
}

/**
 * Read `osdlc/portfolio.yaml` under `root`, or `null` when the repository
 * has none. Throws {@link ConfigProblemsError} when the file has problems.
 * @experimental
 */
export function loadPortfolio(root: string): Portfolio | null {
  const layer = readLayer(resolve(root), join(resolve(root), PORTFOLIO_FILE))
  if (layer.problems.length > 0) throw new ConfigProblemsError([layer.path], layer.problems)
  if (layer.data === null) return null
  const checked = checkPortfolio(layer.data)
  if (!checked.ok) throw new ConfigProblemsError([layer.path], checked.problems)
  return checked.value
}
