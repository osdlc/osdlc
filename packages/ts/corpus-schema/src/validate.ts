/**
 * The corpus-schema validator, for version 0 of the corpus-schema spec
 * (packages/conformance/corpus-schema/SPEC.md). Nothing here knows a particular corpus: every rule
 * comes from the spec, the root file or a type's schema.
 */
import { type Dirent, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, extname, join, posix, relative, resolve as resolvePath, sep } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { Ajv2020, type ErrorObject, type ValidateFunction } from 'ajv/dist/2020.js'
import addFormatsModule, { type FormatsPlugin } from 'ajv-formats'
import { split } from '@osdlc/frontmatter-lossless'
import { parse as parseYaml, YAMLParseError } from 'yaml'
import {
  extractLinks,
  fold,
  FORMATS,
  type Link,
  markdownLink,
  matchWikilink,
  RECORD_EXTENSIONS,
  wikilinkIndex,
  type WikilinkIndex,
} from './links.ts'
import {
  CORPUS_NAME,
  entries,
  hasRootFile,
  REFERENCES,
  SCHEMA,
  listFiles,
  oneLine,
  type PackageId,
  PREFIX,
  readSource,
  resolveSource,
  rootName,
  ROOT_SUFFIXES,
  rootPackage,
  sameBytes,
  skipped,
  whyFailed,
} from './inherit.ts'
import { type FileMatcher, fileMatcher, filePatternProblem } from './files.ts'
import { npmPackageUrl } from './identity.ts'
import {
  finding,
  type Path,
  type ProblemCode,
  problemLine,
  type ValidationProblem,
} from './problems.ts'

// ajv-formats is CommonJS: under Node's ESM loader the plugin is the `default` property.
const addFormats = (addFormatsModule as unknown as { default: FormatsPlugin }).default

/** Where problems go: a corpus, or the outcome of a fix. */
type Sink = Pick<Corpus, 'errors' | 'warnings'>
type Report = (to: Sink, ...at: Parameters<typeof finding>) => void
const fail: Report = (to, ...at) => {
  to.errors.push({ severity: 'error', ...finding(...at) })
}
const warn: Report = (to, ...at) => {
  to.warnings.push({ severity: 'warning', ...finding(...at) })
}

const ROOT_KEYS = new Set([
  'corpus-schema',
  'id',
  'formats',
  'level',
  'extends',
  'references',
  'uses',
])
/** Root keys a later version defines. v0 accepts them and checks nothing in them. */
const RESERVED_KEYS = new Set(['dialect', 'profiles'])

/**
 * A record's data: the YAML frontmatter of a `.md` record, or the whole of a `.yaml` or `.json`
 * record, as parsed. Empty data is `{}`.
 */
export type Data = Record<string, unknown>

/**
 * How an `x-ref` value names its record: a relative link, a bare id, or `[[id]]`.
 *
 * @experimental
 */
export type RefForm = 'link' | 'id' | 'wikilink'
const REF_FORMS: readonly string[] = ['link', 'id', 'wikilink']

export interface Ref {
  /** The property names from the record's top level to the `x-ref`, joined with `.`. */
  field: string
  /** `field`'s names, unjoined. */
  path: string[]
  /**
   * Per name in `path`: the property holds a list, and the walk goes through each item. On the
   * last name, the `x-ref` sits on the list's `items`, so each item is a reference.
   */
  lists: boolean[]
  /** The corpus whose schema holds the `x-ref`. */
  corpus: Corpus
  /** The types as the schema names them: `<type>` or `<prefix>/<type>`. */
  types: string[]
  /** The types they name. Undefined until resolved, or when a name names no type. */
  targets: Type[] | undefined
  form: RefForm
}

export interface Type {
  name: string
  /** The corpus that holds the type. */
  corpus: Corpus
  /** The folder of the type's records: the folder at the corpus root with the type's name. */
  dir: string
  /** The schema file, under `_schema/<name>/`. For a type `uses` gives, the folder `dir`. */
  schemaFile: string
  /** The schema's `x-abstract`: the corpus holds no folder of records for the type. */
  abstract: boolean
  /** The schema as written, or undefined when it does not parse. */
  schema: Data | undefined
  validate: ValidateFunction | undefined
  idPattern: RegExp | undefined
  /** The schema's `x-extends`, as written, and the type it names. */
  extendsName: string | undefined
  base: Type | undefined
  refs: Ref[]
  /** Valid records by id. */
  records: Map<string, { file: string; data: Data }>
  /**
   * Every record file by folded id, for references by id. The first file wins when ids collide. A
   * record whose id or data has errors is here too, so a reference to it adds no second error.
   */
  ids: Map<string, string>
  /** Every record file by its folded file stem, or folder name, where that is not its id. */
  stems: Map<string, string>
  /** The schema's `x-record-file`, as written, when it is a valid file name. */
  recordFile: string | undefined
  /** The schema's `x-files`: for each level it lists, the files allowed there. */
  files: FileRules | undefined
}

/**
 * The levels `x-files` lists: files no record folder owns, files a record folder owns, and the
 * files of a folder that holds no record.
 */
const FILE_LEVELS = ['type', 'record', 'no-record'] as const
type FileLevel = (typeof FILE_LEVELS)[number]
/** One entry of a list: the files it allows and, when it gives a schema, the schema of their data. */
interface FileRule {
  matches: FileMatcher
  /** The entry's place in the schema, when it gives a `schema`. */
  schemaAt?: Path
  validate?: ValidateFunction
}
/** With no list, `type` and `record` allow any file, and no folder goes without a record. */
interface FileRules extends Partial<Record<FileLevel, FileRule[]>> {
  /**
   * The patterns that can be read of a `no-record` list with an error. A folder they accept is still
   * no folder of records, so one bad pattern does not make an error of every file in each of them.
   */
  readable?: FileRule[]
}

/** A record file, valid or not. */
export interface RecordFile {
  type: Type
  id: string
  /** The file's stem, or its record folder's name: what the id is cut from. */
  name: string
  /** The record folder the file is the record of, or undefined. */
  folder: string | undefined
  /** Whether the record is in its type's `records`: its id and its data have no errors. */
  valid: boolean
}

/** A record file in a corpus loaded by the same loader. */
export interface Found {
  corpus: Corpus
  file: string
}

/** One value of an `x-ref` field, and the record it names or why it names none. */
export interface FoundRef {
  file: string
  ref: Ref
  /**
   * The value's place in the record's data: property names, and the index of each list entry on
   * the way, such as `['hasEvidenceLines', 0, 'hasEvidenceItems', 1]`.
   */
  at: (string | number)[]
  value: unknown
  to: Found | undefined
  why: string | undefined
}

/** A link in a record's Markdown body that points at a record file. */
export interface FoundLink {
  file: string
  link: Link
  to: Found
}

export interface Corpus {
  root: string
  /** The corpus folder's real path, which identifies it among the corpora one validation loads. */
  real: string
  /** The package the corpus is (rootPackage), or null for a corpus with a local identity only. */
  package: PackageId | null
  /**
   * The corpus's identity, its unversioned package URL, or undefined for a local corpus. A
   * type's identity adds `#<type>`, and a record's `#<type>/<id>`.
   */
  identity: string | undefined
  name: string
  id: string | undefined
  level: 1 | 2 | undefined
  /** The record extensions the root file's `formats` allow. */
  extensions: string[]
  files: Set<string>
  /** Files and folders by their NFC form, for relative links. */
  filesByNfc: Map<string, string>
  dirsByNfc: Set<string>
  nested: string[]
  /**
   * The corpus's files and those of the corpora it references, as paths under `_references/`,
   * and the files of the corpora nested in it, for looking up bare-name wikilinks.
   */
  wikilinks: WikilinkIndex
  nestedWikilinks: WikilinkIndex
  types: Map<string, Type>
  /** The types `uses` gives whose folder does not exist yet, by the name the folder would have. */
  folderless: Map<string, Type>
  /** Every record file, with its type and id. */
  recordFiles: Map<string, RecordFile>
  /** Each `x-ref` value of a record, as `check` resolved it, valid record or not. */
  refs: FoundRef[]
  /** Each body link of a record to a record file, as `check` resolved it. */
  links: FoundLink[]
  /** Every schema file, a rejected type's included. Only their prose keywords hold links. */
  schemaFiles: Set<string>
  /** Files whose links are checked: the root file, schema files and records, with their data. */
  checked: Map<string, { text: string; data: Data | undefined }>
  /** The prefixes `extends` and `references` declare. */
  declared: Set<string>
  /** The corpora that loaded, by prefix: `extends` gives types, `references` records too. */
  parents: Map<string, Corpus>
  references: Map<string, Corpus>
  /** The prefixes in `references` whose corpus is linked to where it is, with no copy. */
  inPlace: Set<string>
  /** The root file, once it is read as one of this version. */
  rootFile: string | undefined
  /** The files under `_references/`, relative to it. */
  referenceFiles: string[]
  /** The prefixes a checked file links into, through `_references/<prefix>/`. */
  linked: Set<string>
  /**
   * Errors that stop `sync`: in the root file, or a corpus it names that does not resolve or has
   * errors.
   */
  fatal: string[]
  errors: ValidationProblem[]
  warnings: ValidationProblem[]
}

/** A corpus being loaded, or loaded and waiting for its cycle. */
interface Frame {
  corpus: Corpus
  /** Its number in the order the corpora were met. */
  index: number
  /** The lowest number among the corpora, of those not yet finished, that it is known to reach. */
  low: number
}

/**
 * The corpora loaded while validating one corpus. Corpora that name each other in place form a
 * cycle, and none of them can be checked before all are loaded. So one that reaches a corpus met
 * before it waits, and is finished with the first corpus of its cycle: Tarjan's algorithm for
 * strongly connected components.
 */
export interface Loader {
  /** How many corpora were met. */
  met: number
  /** The corpora loaded and checked, by real path. */
  done: Map<string, Corpus>
  /** The chain being loaded. */
  stack: Frame[]
  /** The corpora loaded that wait for one on the stack. */
  waiting: Frame[]
}

/** What `validateCorpus` found in one corpus. */
export interface CorpusReport {
  /** The corpus folder, as passed to `validateCorpus`. */
  root: string
  /** The corpus's name: the `<name>` of its root file, or its folder name when it has none. */
  name: string
  /**
   * The corpus's identity: the unversioned package URL of the package whose package.json names
   * the corpus folder, such as `pkg:npm/%40osdlc/corpus-profile-claims`. Undefined for a corpus
   * in no package. A record's identity is `<identity>#<type>/<id>` (npmPackageUrl builds it).
   */
  identity: string | undefined
  /** The package's version, or undefined when it states none or the corpus is in no package. */
  version: string | undefined
  /** The root file's `id`, or undefined when it has none or it is not a non-empty string. */
  id: string | undefined
  /** The root file's `level`, or undefined when it states none or it is not 1 or 2. */
  level: 1 | 2 | undefined
  /** Valid records by type, then id. A type with no valid records maps to an empty map. */
  records: Map<string, Map<string, Data>>
  /** The corpus-relative path of each valid record, by type, then id. */
  files: Map<string, Map<string, string>>
  /**
   * One line per error, as `<file>: <field>: <message>`, the file relative to the corpus root.
   * The corpus is valid when this is empty.
   */
  errors: string[]
  /** One line per warning, in the same form as `errors`. Warnings do not make a corpus invalid. */
  warnings: string[]
  /**
   * Each line of `errors`, then each line of `warnings`, as data, with a stable `code` to match on.
   *
   * @experimental
   */
  problems: ValidationProblem[]
  /** The corpus-relative paths of the files `fix` rewrote. Empty without `fix`. */
  fixed: string[]
}

/**
 * Every corpus root at or below `dir`, nested ones included: each folder that holds a root file.
 * Each path is `dir` joined with the folder's path below it. Dot folders, `node_modules`,
 * symlinks and a corpus's `_references/` copies are not searched.
 *
 * A folder that cannot be read inside a corpus already found is skipped, since `validateCorpus`
 * reports it as an error of that corpus.
 *
 * @throws Error when `dir`, or a folder below it that is in no corpus found, cannot be read. The
 *   message is one line: `<folder>: cannot read folder (<code>)`.
 */
export function findCorpora(dir: string): string[] {
  const found: string[] = []
  const visit = (path: string, inCorpus: boolean): void => {
    let names: Dirent[]
    try {
      names = entries(path)
    } catch (e) {
      if (inCorpus) return
      throw new Error(`${path}: cannot read folder (${whyFailed(e)})`, { cause: e })
    }
    const isRoot = hasRootFile(names)
    if (isRoot) found.push(path)
    for (const d of names)
      if (d.isDirectory() && !skipped(d.name) && !(isRoot && d.name === REFERENCES))
        visit(join(path, d.name), inCorpus || isRoot)
  }
  visit(dir, false)
  return found
}

/**
 * The corpus's files and folders, relative and with `/`, stopping at nested corpora, and the files
 * of those nested corpora. Symlinks are not followed: the corpus's own are listed in `symlinks`.
 * `_references/` at the root is left out. A folder that cannot be read is an error in `problems`.
 */
function walk(root: string): {
  files: string[]
  dirs: string[]
  nested: string[]
  nestedFiles: string[]
  symlinks: string[]
  problems: ValidationProblem[]
} {
  const files: string[] = []
  const dirs: string[] = []
  const nested: string[] = []
  const nestedFiles: string[] = []
  const symlinks: string[] = []
  const problems: ValidationProblem[] = []
  // A folder inside a nested corpus is that corpus's problem, not this one's.
  const read = (rel: string, inNested = false): Dirent[] => {
    try {
      return entries(join(root, rel))
    } catch (e) {
      if (!inNested)
        fail(
          { errors: problems, warnings: [] },
          'unreadable',
          rel === '' ? '.' : rel,
          '(folder)',
          `cannot read (${whyFailed(e)})`,
        )
      return []
    }
  }
  const visit = (rel: string, names: Dirent[], inNested: boolean): void => {
    for (const d of names) {
      if (skipped(d.name) || (rel === '' && d.name === REFERENCES)) continue
      const path = rel === '' ? d.name : `${rel}/${d.name}`
      if (d.isSymbolicLink() && !inNested) symlinks.push(path)
      if (d.isFile()) (inNested ? nestedFiles : files).push(path)
      if (!d.isDirectory()) continue
      const sub = read(path, inNested)
      const startsNested = !inNested && hasRootFile(sub)
      if (startsNested) nested.push(path)
      else if (!inNested) dirs.push(path)
      visit(path, sub, inNested || startsNested)
    }
  }
  visit('', read(''), false)
  return {
    files: files.sort(),
    dirs: dirs.sort(),
    nested,
    nestedFiles: nestedFiles.sort(),
    symlinks: symlinks.sort(),
    problems,
  }
}

/** YAML parsed with any error on one line, its position counted in `whole` from `offset`. */
function parseYamlAt(yaml: string, whole: string, offset: number): unknown {
  try {
    return parseYaml(yaml, { prettyErrors: false })
  } catch (e) {
    if (!(e instanceof YAMLParseError)) throw e
    const at = offset + e.pos[0]
    const before = whole.slice(0, at)
    const line = before.split('\n').length
    const column = at - before.lastIndexOf('\n')
    throw new Error(`${oneLine(e.message)} at line ${line}, column ${column}`, { cause: e })
  }
}

/**
 * A file's data: the frontmatter of a `.md` file, else the whole file. Empty data is `{}`. Throws
 * on a parse error, with the line and column in the file, or when the data is not a mapping.
 */
export function readData(text: string, ext: string): Data {
  let data: unknown
  if (ext === '.md') {
    const { yaml, yamlRange } = split(text)
    data = yaml === null ? {} : parseYamlAt(yaml, text, yamlRange.start)
  } else if (ext === '.json') data = text.trim() === '' ? {} : JSON.parse(text)
  else data = parseYamlAt(text, text, 0)
  data ??= {}
  if (typeof data !== 'object' || Array.isArray(data))
    throw new Error('must be a mapping, not a scalar or list')
  return data as Data
}

const BAD_ID_CHAR = /[/\\:*?"<>|[\]#^\p{Cc}]/u

/**
 * Why `id` breaks the spec's id rules, or undefined when it follows them. The reason reads after
 * the id, as in `"a/b" holds "/"`. A type's `x-id-pattern` is not checked here.
 */
export function idProblem(id: string): string | undefined {
  if (id === '') return 'is empty'
  const bad = BAD_ID_CHAR.exec(id)?.[0]
  if (bad !== undefined) return `holds ${JSON.stringify(bad)}`
  if (/^[ .]|[ .]$/.test(id)) return 'starts or ends with a space or a dot'
  return undefined
}

/** One ajv error's field, as an error line shows it, its place in the data, and its message. */
function placed(e: ErrorObject): { field: string; path: Path; message: string } {
  // instancePath is a JSON Pointer, which writes `/` in a name as `~1` and `~` as `~0`.
  const path: Path = e.instancePath
    .split('/')
    .slice(1)
    .map((name) => name.replace(/~1/g, '/').replace(/~0/g, '~'))
  const at = (names: Path, message: string) => ({ field: names.join('.'), path: names, message })
  if (e.keyword === 'additionalProperties')
    return at([...path, String(e.params.additionalProperty)], 'unknown field')
  // It also refuses each field that only a failing rule, such as a `then`, describes.
  if (e.keyword === 'unevaluatedProperties')
    return at(
      [...path, String(e.params.unevaluatedProperty)],
      'not allowed: an unknown field, or one of a rule that did not pass',
    )
  if (e.keyword === 'required') return at([...path, String(e.params.missingProperty)], 'required')
  if (e.schemaPath.endsWith('/false schema'))
    return at(path, 'not allowed here (see the if/then rule in the schema)')
  const message = e.message ?? 'invalid'
  const field = path.length === 0 ? '(data)' : path.join('.')
  // The line names the object, as the message names the field.
  if (e.keyword === 'dependentRequired')
    return { field, path: [...path, String(e.params.missingProperty)], message }
  return { field, path, message }
}

/** Render one ajv error as `field: message`. */
export function describe(e: ErrorObject): string {
  const { field, message } = placed(e)
  return `${field}: ${message}`
}

/** `path` with each step into a list as a number, as `data` has it. */
function indexed(path: Path, data: unknown): Path {
  let node = data
  return path.map((k) => {
    const step = Array.isArray(node) ? Number(k) : k
    node = node === null || typeof node !== 'object' ? undefined : (node as Data)[k]
    return step
  })
}

/**
 * Report each way `data`, the data of `file`, fails one of `validators`, each once. `hint` ends the
 * first message. Returns whether there was any.
 */
function reportFailures(
  c: Corpus,
  file: string,
  data: Data,
  validators: ValidateFunction[],
  hint: () => string = () => '',
): boolean {
  const failures = new Map<string, ValidationProblem>()
  for (const validate of validators)
    if (!validate(data))
      // The if/then wrapper repeats the `then` failure at the root.
      for (const e of validate.errors ?? []) {
        if (e.keyword === 'if') continue
        const { field, path, message } = placed(e)
        const found = finding('schema_mismatch', file, field, message, indexed(path, data))
        const line = problemLine(found)
        if (!failures.has(line))
          failures.set(line, { severity: 'error', ...found, keyword: e.keyword })
      }
  const all = [...failures.values()]
  if (all[0] !== undefined) all[0].message += hint()
  c.errors.push(...all)
  return all.length > 0
}

/** Paths to every object in a schema that holds `keyword`. */
function places(keyword: string, node: unknown, path: Path = []): Path[] {
  if (node === null || typeof node !== 'object') return []
  const here = !Array.isArray(node) && keyword in node ? [path] : []
  const step = (k: string): string | number => (Array.isArray(node) ? Number(k) : k)
  return [
    ...here,
    ...Object.entries(node).flatMap(([k, v]) => places(keyword, v, [...path, step(k)])),
  ]
}

/**
 * The property names and list flags of the `x-ref` at schema `place`, or undefined when it sits
 * where a value is not reached: `properties.<name>` steps, each optionally followed by `items`,
 * and the last either on the property or on its `items`.
 */
function refPath(place: Path): { path: string[]; lists: boolean[] } | undefined {
  const path: string[] = []
  const lists: boolean[] = []
  for (let i = 0; i < place.length;) {
    const name = place[i + 1]
    if (place[i] !== 'properties' || typeof name !== 'string') return undefined
    const list = place[i + 2] === 'items'
    path.push(name)
    lists.push(list)
    i += list ? 3 : 2
  }
  return path.length === 0 ? undefined : { path, lists }
}

/** Each value `ref` reaches in `data`, with its place. Missing and null values, and levels that are not objects, yield nothing. */
function refValues(data: Data, ref: Ref): { at: (string | number)[]; value: unknown }[] {
  const out: { at: (string | number)[]; value: unknown }[] = []
  const walk = (node: unknown, depth: number, at: (string | number)[]): void => {
    if (node === null || typeof node !== 'object' || Array.isArray(node)) return
    const key = ref.path[depth] as string
    const value = Object.hasOwn(node, key) ? (node as Data)[key] : undefined
    const here = [...at, key]
    const last = depth === ref.path.length - 1
    // On the last name, a list property holding a non-list is one value; on an inner name the walk stops. The schema says whether either is allowed.
    const list = ref.lists[depth] === true && Array.isArray(value)
    for (const [i, v] of (list ? (value as unknown[]) : [value]).entries()) {
      const place = list ? [...here, i] : here
      if (last) {
        if (v !== undefined && v !== null) out.push({ at: place, value: v })
      } else if (list || !ref.lists[depth]) walk(v, depth + 1, place)
    }
  }
  walk(data, 0, [])
  return out
}

const stem = (file: string): string => basename(file, extname(file))

/** A file name with no path, such as README.md. */
const RECORD_FILE = /^[^/\\]+\.[a-z]+$/

/** The `x-record-file` of `type`, or of the nearest type up its chain that has one. */
export const recordFileOf = (type: Type): string | undefined =>
  chain(type).find((t) => t.recordFile !== undefined)?.recordFile

/** Whether `path`, in the type folder `dir`, sits in a narrative folder: one whose name starts `_`. */
export const inNarrative = (dir: string, path: string): boolean =>
  path
    .slice(dir.length + 1)
    .split('/')
    .slice(0, -1)
    .some((part) => part.startsWith('_'))

/** The extension a new record gets: `.md` when `extensions` allows it, else the first. */
export function preferredExtension(extensions: string[]): string {
  return extensions.includes('.md') ? '.md' : (extensions[0] ?? '.md')
}

/**
 * A record's id, from `name`, its file stem or record-folder name. With no `x-id-pattern` up the
 * chain it is `name`. Otherwise it is the longest of `name` and the parts of `name` that end just
 * before a `-` that every pattern matches, so `P-0002-be-kind` with `^P-[0-9]{4}$` has the id
 * `P-0002`. Undefined when none matches.
 */
export function idOf(types: Type[], name: string): string | undefined {
  const patterns = types.flatMap((t) => (t.idPattern === undefined ? [] : [t.idPattern]))
  if (patterns.length === 0) return name
  const ends = [name.length, ...[...name.matchAll(/-/g)].map((m) => m.index).reverse()]
  for (const end of ends) {
    const id = name.slice(0, end)
    if (id !== '' && patterns.every((p) => p.test(id))) return id
  }
  return undefined
}

const realOrSame = (path: string): string => {
  try {
    return realpathSync(path)
  } catch {
    return resolvePath(path)
  }
}

/**
 * Whether `a` and `b` are one corpus: the same folder, or two folders of one package, which hold
 * the same files, since a graph holds one version of each corpus.
 */
export const sameCorpus = (a: Corpus, b: Corpus): boolean =>
  a === b || (a.identity !== undefined && a.identity === b.identity)

/** Whether `a` and `b` are one type: one name in one corpus, by identity. */
const sameType = (a: Type, b: Type): boolean => a.name === b.name && sameCorpus(a.corpus, b.corpus)

/** `type`, then each type it extends, nearest first. */
export function chain(type: Type): Type[] {
  const out: Type[] = []
  for (let t: Type | undefined = type; t !== undefined && !out.includes(t); t = t.base) out.push(t)
  return out
}

/**
 * Read the root file, the corpora it names, the types and their records, checking everything but
 * links. Each corpus named in `extends` or `references` is loaded and checked in full, once per
 * `loader`.
 */
export function load(
  root: string,
  loader: Loader = { met: 0, done: new Map(), stack: [], waiting: [] },
): Corpus {
  const pkg = rootPackage(root)
  const { files, dirs, nested, nestedFiles, symlinks, problems } = walk(root)
  const c: Corpus = {
    root,
    real: realOrSame(root),
    package: pkg,
    identity: pkg === null ? undefined : npmPackageUrl(pkg.name),
    name: basename(resolvePath(root)),
    id: undefined,
    level: undefined,
    extensions: ['.md'],
    files: new Set(files),
    filesByNfc: new Map(files.map((f) => [f.normalize('NFC'), f])),
    dirsByNfc: new Set(dirs.map((d) => d.normalize('NFC'))),
    nested,
    wikilinks: wikilinkIndex(files),
    nestedWikilinks: wikilinkIndex(nestedFiles),
    types: new Map(),
    folderless: new Map(),
    recordFiles: new Map(),
    refs: [],
    links: [],
    checked: new Map(),
    schemaFiles: new Set(),
    declared: new Set(),
    parents: new Map(),
    references: new Map(),
    inPlace: new Set(),
    rootFile: undefined,
    referenceFiles: listFiles(join(root, REFERENCES)),
    linked: new Set(),
    fatal: [],
    errors: problems,
    warnings: [],
  }
  const walked = c.errors.length
  const top = readRoot(c)
  if (top === undefined) {
    c.fatal.push(...c.errors.slice(walked).map(problemLine))
    return c
  }
  c.extensions = top.extensions
  c.rootFile = top.file
  const before = loader.waiting.length
  const index = loader.met++
  const frame: Frame = { corpus: c, index, low: index }
  loader.stack.push(frame)
  readSources(c, top.file, top.data, 'extends', loader)
  readSources(c, top.file, top.data, 'references', loader)
  loader.stack.pop()
  if (c.inPlace.size === 0) checkVersions(c, top.file)
  // Two prefixes can name one corpus in place, and then each of its files is listed twice.
  const refFiles = [...c.references].flatMap(([prefix, r]) =>
    [...r.files].map((f) =>
      c.inPlace.has(prefix) ? pathFrom(c, r, f) : `${REFERENCES}/${prefix}/${f}`,
    ),
  )
  if (refFiles.length > 0) c.wikilinks = wikilinkIndex([...new Set([...files, ...refFiles])])
  const used = readUses(c, top.file, top.data)
  // Every root-file error stops sync, as does a named corpus that does not resolve or has errors.
  c.fatal.push(...c.errors.slice(walked).map(problemLine))
  const schemaFiles = readTypes(c, dirs, used)
  c.schemaFiles = schemaFiles
  for (const link of symlinks)
    if ([...c.types.values()].some((t) => link.startsWith(`${t.dir}/`)))
      warn(c, 'symlink_not_followed', link, '(symlink)', 'not followed, so not checked')
  readRecords(c, files, dirs, top.extensions, schemaFiles)

  const below = loader.stack.at(-1)
  if (frame.low < index && below !== undefined) {
    below.low = Math.min(below.low, frame.low)
    loader.waiting.push(frame)
    return c
  }
  // Every corpus of the cycle is loaded. The caller checks `c` itself.
  const others = loader.waiting.splice(before).map((w) => w.corpus)
  for (const k of [...others, c]) finish(k)
  for (const k of others) {
    check(k)
    loader.done.set(k.real, k)
  }
  return c
}

/** What a corpus with in-place references leaves until those corpora are loaded too. */
function finish(c: Corpus): void {
  if (c.inPlace.size === 0 || c.rootFile === undefined) return
  linkRefs(c)
  const before = c.errors.length
  checkVersions(c, c.rootFile)
  c.fatal.push(...c.errors.slice(before).map(problemLine))
}

/** `file` of corpus `to` as a path from the root of `c`, with `/`. */
const pathFrom = (c: Corpus, to: Corpus, file: string): string =>
  relative(c.real, join(to.real, file)).split(sep).join('/')

/** `file`'s text, and its data. Reports a file it cannot read or parse, and leaves that part out. */
function readFile(c: Corpus, file: string): { text?: string; data?: Data } {
  let text: string
  try {
    text = readFileSync(join(c.root, file), 'utf8')
  } catch (e) {
    fail(c, 'unreadable', file, '(file)', `cannot read (${whyFailed(e)})`)
    return {}
  }
  try {
    return { text, data: readData(text, extname(file)) }
  } catch (e) {
    fail(c, 'data_invalid', file, '(data)', oneLine((e as Error).message))
    return { text }
  }
}

/** `file`'s data, as `readFile` reads it, its text kept for the link checks. */
function readChecked(c: Corpus, file: string): Data | undefined {
  const { text, data } = readFile(c, file)
  if (text !== undefined) c.checked.set(file, { text, data })
  return data
}

/**
 * Check the root file. Returns it, its data and the record extensions it allows, or undefined to
 * stop.
 */
function readRoot(c: Corpus): { file: string; data: Data; extensions: string[] } | undefined {
  // `files` is sorted, so the first root file is the same on every run.
  const rootFiles = [...c.files].filter((f) => !f.includes('/') && rootName(f) !== undefined)
  const rootFile = rootFiles[0]
  if (rootFile === undefined) {
    fail(c, 'root_missing', '.', '(folder)', `no root file, <name>${ROOT_SUFFIXES.join(', ')}`)
    return undefined
  }
  for (const f of rootFiles.slice(1))
    fail(c, 'root_duplicate', f, '(file)', `a folder holds one root file, and ${rootFile} is one`)
  c.name = rootName(rootFile) as string
  if (!CORPUS_NAME.test(c.name))
    fail(
      c,
      'corpus_name_invalid',
      rootFile,
      '(file)',
      `the corpus name "${c.name}" holds only lowercase letters, digits and -`,
    )
  const data = readChecked(c, rootFile)
  if (data === undefined) return undefined
  if (data['corpus-schema'] !== 0) {
    fail(
      c,
      'spec_version_unsupported',
      rootFile,
      'corpus-schema',
      'must be 0, the only version this validator supports',
    )
    return undefined
  }
  const id = data['id']
  if (id !== undefined && (typeof id !== 'string' || id.trim() === ''))
    fail(c, 'corpus_id_invalid', rootFile, 'id', 'must be a non-empty string')
  else c.id = id
  const level = data['level']
  if (level === 1 || level === 2) c.level = level
  else if (level !== undefined) fail(c, 'level_invalid', rootFile, 'level', 'must be 1 or 2')
  for (const key of Object.keys(data))
    if (RESERVED_KEYS.has(key))
      warn(c, 'root_key_reserved', rootFile, [key], 'reserved for a later version; not checked yet')
    else if (!ROOT_KEYS.has(key))
      warn(c, 'root_key_unknown', rootFile, [key], 'not a corpus-schema v0 key')

  const formats = data['formats'] ?? ['md']
  const list: unknown[] = Array.isArray(formats) ? formats : []
  if (
    list.length === 0 ||
    list.some((f) => typeof f !== 'string' || !Object.hasOwn(FORMATS, f)) ||
    new Set(list).size < list.length
  ) {
    fail(
      c,
      'formats_invalid',
      rootFile,
      'formats',
      'must list one or more of md, yaml, json, once each',
    )
    return { file: rootFile, data, extensions: ['.md'] }
  }
  return { file: rootFile, data, extensions: list.map((f) => FORMATS[String(f)] as string) }
}

/**
 * Resolve and load each corpus the root file names under `key`: the parents `extends` gives types
 * from, or the corpora `references` reads. One that does not resolve, closes a cycle or has errors
 * of its own is an error here.
 */
function readSources(
  c: Corpus,
  rootFile: string,
  data: Data,
  key: 'extends' | 'references',
  loader: Loader,
): void {
  const map = data[key]
  if (map === undefined) return
  if (map === null || typeof map !== 'object' || Array.isArray(map)) {
    fail(
      c,
      'sources_invalid',
      rootFile,
      key,
      'must map each prefix to a package name or a ./ or ../ path',
    )
    return
  }
  if (key === 'extends' && c.level !== 2) {
    fail(c, 'level_2_required', rootFile, 'extends', 'needs level: 2 in the root file')
    // Declared, so a type that names one of them adds no second error.
    for (const prefix of Object.keys(map)) c.declared.add(prefix)
    return
  }
  const into = key === 'extends' ? c.parents : c.references
  for (const [prefix, value] of Object.entries(map)) {
    const at = [key, prefix]
    if (!PREFIX.test(prefix)) {
      fail(c, 'prefix_invalid', rootFile, at, 'a prefix holds only lowercase letters, digits and -')
      continue
    }
    if (c.declared.has(prefix)) {
      fail(
        c,
        'prefix_duplicate',
        rootFile,
        at,
        `${prefix} is in extends too; a prefix sits in one key`,
      )
      continue
    }
    c.declared.add(prefix)
    const read = readSource(value, key)
    if ('problem' in read) {
      fail(c, 'source_invalid', rootFile, at, read.problem)
      continue
    }
    const { source, inPlace } = read
    const r = resolveSource(c.root, source)
    if ('problem' in r) {
      fail(c, 'source_unresolved', rootFile, at, r.problem)
      continue
    }
    // A corpus not finished reaches this one, so naming it closes a cycle.
    const unfinished = (): Frame | undefined =>
      [...loader.stack, ...loader.waiting].find((f) => f.corpus.real === r.dir)
    const met = unfinished()
    let named = met?.corpus ?? loader.done.get(r.dir)
    if (met !== undefined) {
      const frame = loader.stack.at(-1) as Frame
      frame.low = Math.min(frame.low, met.index)
    }
    if (named === undefined) {
      named = load(r.dir, loader)
      if (unfinished() === undefined) {
        check(named)
        loader.done.set(r.dir, named)
      }
    }
    // Each step of a cycle that is not in place is an error at the corpus that takes it, so the
    // errors of a corpus do not depend on where loading started.
    if (named === c || (!inPlace && unfinished() !== undefined)) {
      const names = pathBetween(named, c, loader.stack).map((k) => k.name)
      const cycle = [c.name, ...names].join(' → ')
      fail(c, 'source_cycle', rootFile, at, `${source} closes a cycle: ${cycle}`)
      continue
    }
    // A corpus in place is a corpus of its own beside this one, checked by itself, and its errors
    // may come from this one. It only has to be a corpus.
    const first = inPlace && named.rootFile !== undefined ? undefined : named.errors[0]
    if (first !== undefined)
      fail(
        c,
        'source_has_errors',
        rootFile,
        at,
        `${source} has ${named.errors.length} error(s); the first: ${problemLine(first)}`,
      )
    // `sync` does not copy a corpus with errors. In a cycle, each copy would hold the last one.
    if (inPlace && named.rootFile === undefined) continue
    into.set(prefix, named)
    if (inPlace) c.inPlace.add(prefix)
  }
}

/** The shortest chain of named corpora from `from` to `to`, by those loaded and those on `stack`. */
function pathBetween(from: Corpus, to: Corpus, stack: Frame[]): Corpus[] {
  const queue: Corpus[][] = [[from]]
  const seen = new Set<Corpus>([from])
  for (const path of queue) {
    const last = path.at(-1) as Corpus
    if (last === to) return path
    const at = stack.findIndex((f) => f.corpus === last)
    const loading = at < 0 ? undefined : stack[at + 1]?.corpus
    for (const next of [loading, ...last.parents.values(), ...last.references.values()])
      if (next !== undefined && !seen.has(next)) {
        seen.add(next)
        queue.push([...path, next])
      }
  }
  // The way there goes through a step already cut as an error.
  return [from, to]
}

/** A type `uses` names, under the local name it gives the type's folder. */
interface Used {
  type: Type
  /** The entry that names it, as written: `<prefix>/<type>` or `<prefix>/*`. */
  entry: string
}

/**
 * The parent types the root file's `uses` names, by the folder name each one gives: `<type>` for
 * `<prefix>/<type>`, and every type of the parent for `<prefix>/*`. Two types under one name is an
 * error, and the name is left out.
 */
function readUses(c: Corpus, rootFile: string, data: Data): Map<string, Used> {
  const used = new Map<string, Used>()
  const value = data['uses']
  if (value === undefined) return used
  if (c.level !== 2) {
    fail(c, 'level_2_required', rootFile, 'uses', 'needs level: 2 in the root file')
    return used
  }
  const entries = typeof value === 'string' ? [value] : value
  if (!Array.isArray(entries) || entries.some((e) => typeof e !== 'string')) {
    fail(
      c,
      'uses_invalid',
      rootFile,
      'uses',
      'must be <prefix>/<type>, <prefix>/*, or a list of them',
    )
    return used
  }
  const clashes = new Set<string>()
  for (const entry of entries as string[]) {
    const slash = entry.indexOf('/')
    if (slash < 0) {
      fail(
        c,
        'uses_invalid',
        rootFile,
        'uses',
        `"${entry}" names no parent; write <prefix>/<type> or <prefix>/*`,
      )
      continue
    }
    const prefix = entry.slice(0, slash)
    const rest = entry.slice(slash + 1)
    const found: Type[] = []
    if (rest === '*') {
      const parent = parentFor(c, prefix)
      if (typeof parent === 'string')
        fail(c, 'uses_unresolved', rootFile, 'uses', `"${entry}" ${parent}`)
      else if (parent !== undefined) found.push(...parent.types.values())
    } else {
      const type = lookupType(c, entry, true)
      if (type !== undefined && 'problem' in type)
        fail(c, 'uses_unresolved', rootFile, 'uses', `"${entry}" ${type.problem}`)
      else if (type !== undefined) found.push(type)
    }
    for (const type of found) {
      const other = used.get(type.name)
      if (other === undefined) used.set(type.name, { type, entry })
      else if (!sameType(other.type, type) && !clashes.has(type.name)) {
        clashes.add(type.name)
        fail(
          c,
          'uses_ambiguous',
          rootFile,
          'uses',
          `"${type.name}" is both ${other.entry} and ${entry}; build the folder's type with x-extends`,
        )
      }
    }
  }
  for (const name of clashes) used.delete(name)
  return used
}

/** The parent `extends` names under `prefix`, a problem, or undefined for one that did not load. */
function parentFor(c: Corpus, prefix: string): Corpus | string | undefined {
  const parent = c.parents.get(prefix)
  if (parent !== undefined) return parent
  if (c.references.has(prefix))
    return `names "${prefix}", which is in references; references give no types to build on or use, so name the corpus in extends`
  // A declared parent that did not load is already an error at its extends entry.
  return c.declared.has(prefix)
    ? undefined
    : `names unknown prefix "${prefix}"; neither extends nor references declares it`
}

/**
 * The type `name` names from corpus `c`. A name without `/` is a local type. `<prefix>/<type>`
 * names a type of a corpus in `extends` or, unless `build`, in `references`. A longer path, such
 * as `b/c/principles`, follows `references` from corpus to corpus, for reading only. `build` is
 * for `x-extends` and `uses`, which take types only from `extends`.
 */
function lookupType(
  c: Corpus,
  name: string,
  build = false,
): Type | { problem: string } | undefined {
  const parts = name.split('/')
  const typeName = parts.pop() as string
  if (parts.length === 0) return c.types.get(name) ?? { problem: `names unknown type "${name}"` }
  const [first, ...rest] = parts as [string, ...string[]]
  if (build && rest.length > 0)
    return {
      problem: `names "${name}", a type through references; x-extends and uses take a type of a corpus in extends`,
    }
  let from: Corpus | string | undefined = build
    ? parentFor(c, first)
    : (c.references.get(first) ?? parentFor(c, first))
  for (const [i, prefix] of rest.entries()) {
    if (typeof from !== 'object') break
    const next: Corpus | undefined = from.references.get(prefix)
    const path = parts.slice(0, i + 1).join('/')
    // A corpus that did not load is already an error of its own.
    if (next === undefined)
      return from.declared.has(prefix) && !from.parents.has(prefix)
        ? undefined
        : { problem: `names "${name}", but ${path} references no corpus as ${prefix}` }
    from = next
  }
  if (from === undefined) return undefined
  if (typeof from === 'string') return { problem: from }
  const type = from.types.get(typeName)
  return type ?? { problem: `names "${name}", but ${parts.join('/')} has no such type` }
}

/** A JSON Schema compiler that knows the spec's keywords. */
function newAjv(): Ajv2020 {
  // strictSchema only: a misspelled keyword is an error. The other strict options reject valid
  // JSON Schema 2020-12, such as `properties` without `type: object`. addUsedSchema off keeps each
  // type's schema apart: two may share a `$id`, and one cannot `$ref` another.
  const ajv = new Ajv2020({
    allErrors: true,
    addUsedSchema: false,
    strictSchema: true,
    strictTypes: false,
    strictTuples: false,
    strictRequired: false,
  })
  addFormats(ajv)
  for (const keyword of ['x-id-pattern', 'x-extends', 'x-identity', 'x-record-file'])
    ajv.addKeyword({ keyword, schemaType: 'string' })
  ajv.addKeyword({ keyword: 'x-abstract', schemaType: 'boolean' })
  // readTypes checks these values itself, for clearer messages.
  for (const keyword of ['x-ref', 'x-ref-form', 'x-files']) ajv.addKeyword({ keyword })
  return ajv
}

/**
 * Find the types: folders in `_schema/` holding `<their name>.schema.{md,yaml,json}`, and folders
 * at the corpus root with no type of their name that are named after a type `uses` names. A
 * type's records sit in the folder at the corpus root with its name. Returns every schema file,
 * those left outside `_schema/` included.
 */
function readTypes(c: Corpus, dirs: string[], used: Map<string, Used>): Set<string> {
  const ajv = newAjv()
  const schemaFiles = new Set<string>()
  const typeDirs = new Map<string, string>()
  const holdsRecords = new Set(
    [...c.files].filter((f) => RECORD_EXTENSIONS.includes(extname(f))).map((f) => posix.dirname(f)),
  )
  const schemasIn = (dir: string, name: string): string[] =>
    RECORD_EXTENSIONS.map((ext) => `${dir}/${name}.schema${ext}`).filter((f) => c.files.has(f))
  // A schema file named after its folder, outside _schema/, defines no type: it is where a type's
  // schema sat before. It is still read, so its links are checked.
  const misplaced = new Set<string>()
  for (const dir of dirs) {
    if (dir === SCHEMA || dir.startsWith(`${SCHEMA}/`)) continue
    const name = basename(dir)
    for (const f of schemasIn(dir, name)) {
      schemaFiles.add(f)
      misplaced.add(dir)
      fail(
        c,
        'schema_misplaced',
        f,
        '(file)',
        dir.includes('/')
          ? `a schema file sits in ${SCHEMA}/ at the corpus root, and so defines no type here`
          : `a schema file sits in ${SCHEMA}/${name}/; corpus-schema migrate moves it there`,
      )
      readChecked(c, f)
    }
  }
  const folders = new Set(dirs.filter((d) => d !== SCHEMA && !d.includes('/')))
  const defined = new Set(
    dirs
      .filter((d) => d.startsWith(`${SCHEMA}/`) && !d.slice(SCHEMA.length + 1).includes('/'))
      .map((d) => basename(d)),
  )
  // By name, so the types come in the order of their names whichever way each one is given.
  for (const name of [...new Set([...folders, ...defined])].sort()) {
    const dir = name
    const schemaDir = `${SCHEMA}/${name}`
    const found = defined.has(name) ? schemasIn(schemaDir, name) : []
    const schemaFile = found[0]
    const use = used.get(name)
    if (schemaFile === undefined) {
      if (defined.has(name))
        fail(
          c,
          'schema_missing',
          schemaDir,
          '(folder)',
          `holds no schema file named ${name}.schema.md, .yaml or .json`,
        )
      if (!folders.has(name) || defined.has(name)) continue
      if (use !== undefined) useType(c, dir, use, typeDirs)
      else if (holdsRecords.has(dir) && !misplaced.has(dir)) warnLikeParentType(c, dir)
      continue
    }
    if (use !== undefined)
      fail(
        c,
        'type_defined_and_used',
        schemaFile,
        '(schema)',
        `uses names ${use.entry}, so the corpus defines no type ${name}; to add fields, take ${name} out of uses and write x-extends here`,
      )
    for (const f of found) schemaFiles.add(f)
    for (const f of found.slice(1))
      fail(
        c,
        'schema_duplicate',
        f,
        '(file)',
        `a type holds one schema file, and ${schemaFile} is one`,
      )
    const clash = typeDirs.get(fold(name))
    if (clash !== undefined) {
      fail(c, 'type_name_duplicate', schemaDir, '(folder)', `type name is also used by ${clash}`)
      // A rejected type's schema is still read, so its links are checked.
      readChecked(c, schemaFile)
      continue
    }
    typeDirs.set(fold(name), schemaDir)
    const nameProblem = idProblem(name)
    if (nameProblem !== undefined)
      fail(c, 'type_name_invalid', schemaDir, '(folder)', `type name ${nameProblem}`)

    const type: Type = {
      name,
      corpus: c,
      dir,
      schemaFile,
      abstract: false,
      schema: undefined,
      validate: undefined,
      idPattern: undefined,
      extendsName: undefined,
      base: undefined,
      refs: [],
      records: new Map(),
      ids: new Map(),
      stems: new Map(),
      recordFile: undefined,
      files: undefined,
    }
    c.types.set(name, type)
    const schema = readChecked(c, schemaFile)
    if (schema === undefined) continue
    type.schema = schema
    if (c.level === 2 && Object.keys(schema).every((k) => k === 'x-abstract'))
      fail(
        c,
        'schema_empty',
        schemaFile,
        '(schema)',
        'empty, but a level 2 corpus gives each type a schema',
      )
    for (const place of places('x-abstract', schema))
      if (place.length > 0)
        fail(c, 'keyword_misplaced', schemaFile, place, 'x-abstract sits only at the schema root')
    type.abstract = schema['x-abstract'] === true
    // A type and its records are joined by name alone, so a type says when it has no records.
    if (type.abstract && folders.has(name))
      fail(
        c,
        'abstract_type_has_folder',
        dir,
        '(folder)',
        `type ${name} is x-abstract, so it has no folder of records; take x-abstract out of ${schemaFile}`,
      )
    if (!type.abstract && !folders.has(name))
      fail(
        c,
        'type_folder_missing',
        schemaFile,
        '(schema)',
        `type ${name} has no folder ${name}/ for its records; add the folder, or write x-abstract: true for a type with no records`,
      )
    const pattern = schema['x-id-pattern']
    if (typeof pattern === 'string')
      try {
        type.idPattern = new RegExp(pattern, 'u')
      } catch (e) {
        fail(c, 'id_pattern_invalid', schemaFile, 'x-id-pattern', oneLine((e as Error).message))
      }
    for (const place of places('x-extends', schema))
      if (place.length > 0)
        fail(c, 'keyword_misplaced', schemaFile, place, 'x-extends sits only at the schema root')
    if (typeof schema['x-extends'] === 'string') type.extendsName = schema['x-extends']
    for (const place of places('x-identity', schema))
      if (place.length > 0)
        fail(c, 'keyword_misplaced', schemaFile, place, 'x-identity sits only at the schema root')
    checkIdentity(c, schemaFile, name, schema['x-identity'])
    for (const place of places('x-record-file', schema))
      if (place.length > 0)
        fail(
          c,
          'keyword_misplaced',
          schemaFile,
          place,
          'x-record-file sits only at the schema root',
        )
    const recordFile = schema['x-record-file']
    if (typeof recordFile === 'string')
      if (RECORD_FILE.test(recordFile) && RECORD_EXTENSIONS.includes(extname(recordFile)))
        type.recordFile = recordFile
      else
        fail(
          c,
          'record_file_name_invalid',
          schemaFile,
          'x-record-file',
          'must be a file name with a .md, .yaml or .json extension, such as README.md',
        )
    for (const place of places('x-files', schema))
      if (place.length > 0)
        fail(c, 'keyword_misplaced', schemaFile, place, 'x-files sits only at the schema root')
    if (schema['x-files'] !== undefined)
      type.files = readFileRules(c, schemaFile, schema['x-files'])
    for (const place of places('x-ref', schema)) {
      const walked = refPath(place)
      if (walked === undefined) {
        fail(
          c,
          'keyword_misplaced',
          schemaFile,
          place,
          'x-ref sits only on a property, or on the items of a list property, of the record or of an object or list of objects inside it',
        )
        continue
      }
      const { path, lists } = walked
      const field = path.join('.')
      let holder = schema as Data
      for (const [i, key] of path.entries()) {
        holder = (holder['properties'] as Record<string, Data>)[key] as Data
        if (lists[i]) holder = holder['items'] as Data
      }
      const named = holder['x-ref']
      const types = typeof named === 'string' ? [named] : named
      if (!Array.isArray(types) || types.length === 0 || types.some((t) => typeof t !== 'string')) {
        fail(
          c,
          'ref_types_invalid',
          schemaFile,
          field,
          'x-ref must name a type or list one or more types',
          place,
        )
        continue
      }
      const form = holder['x-ref-form'] ?? 'link'
      if (typeof form !== 'string' || !REF_FORMS.includes(form)) {
        fail(
          c,
          'ref_form_invalid',
          schemaFile,
          field,
          'x-ref-form must be link, id or wikilink',
          place,
        )
        continue
      }
      type.refs.push({
        field,
        path,
        lists,
        corpus: c,
        types,
        targets: undefined,
        form: form as RefForm,
      })
    }
    for (const place of places('x-ref-form', schema)) {
      const holder = place.reduce<unknown>((n, k) => (n as Data)[k], schema) as Data
      if (!('x-ref' in holder))
        fail(
          c,
          'keyword_misplaced',
          schemaFile,
          place.length === 0 ? '(schema)' : place,
          'x-ref-form sits only beside x-ref',
        )
    }
  }
  const taken = new Set([...folders, ...defined, ...c.nested].map(fold))
  for (const [name, use] of used)
    if (!taken.has(fold(name))) c.folderless.set(name, usedType(c, name, use))
  linkTypes(c)
  for (const type of c.types.values()) {
    // A type `uses` gives has no schema of its own: the parent's checks its records.
    if (type.schema === undefined) continue
    closedAbove(type)
    try {
      type.validate = ajv.compile(flattened(type))
      compileFileSchemas(type)
    } catch (e) {
      fail(c, 'schema_invalid', type.schemaFile, '(schema)', oneLine((e as Error).message))
    }
  }
  for (const n of c.nested) {
    if (n === SCHEMA || n.startsWith(`${SCHEMA}/`))
      fail(c, 'corpus_misplaced', n, '(folder)', `a corpus must not sit inside ${SCHEMA}/`)
    const inType = [...c.types.values()].find((t) => n.startsWith(`${t.dir}/`))
    if (inType !== undefined)
      fail(
        c,
        'corpus_misplaced',
        n,
        '(folder)',
        `a corpus must not sit inside type folder ${inType.dir}`,
      )
  }
  return schemaFiles
}

/**
 * Check a schema's `x-identity`, which must be the type's identity: the corpus's unversioned
 * package URL and `#<type>`. A local corpus has no identity to match, so its `x-identity` is not
 * checked.
 */
function checkIdentity(c: Corpus, schemaFile: string, name: string, value: unknown): void {
  if (typeof value !== 'string') return
  if (c.package === null) {
    warn(
      c,
      'identity_not_checked',
      schemaFile,
      'x-identity',
      'not checked, since the corpus is in no package',
    )
    return
  }
  const want = npmPackageUrl(c.package.name, undefined, [name])
  if (value !== want)
    fail(c, 'identity_mismatch', schemaFile, 'x-identity', `must be ${want}, the type's identity`)
}

/** Make `dir` a type that uses a parent's type as it is, as `uses` names it. */
function useType(c: Corpus, dir: string, use: Used, typeDirs: Map<string, string>): void {
  const name = dir
  const clash = typeDirs.get(fold(name))
  if (clash !== undefined) {
    fail(c, 'type_name_duplicate', dir, '(folder)', `type name is also used by ${clash}`)
    return
  }
  typeDirs.set(fold(name), dir)
  c.types.set(name, usedType(c, dir, use))
}

/** The local type of the folder `dir` that uses a parent's type as it is. */
function usedType(c: Corpus, dir: string, use: Used): Type {
  return {
    name: dir,
    corpus: c,
    dir,
    schemaFile: dir,
    abstract: false,
    schema: undefined,
    validate: undefined,
    idPattern: undefined,
    extendsName: undefined,
    base: use.type,
    refs: [],
    records: new Map(),
    ids: new Map(),
    stems: new Map(),
    recordFile: undefined,
    files: undefined,
  }
}

/** The edit distance between `a` and `b`, after folding. */
function distance(a: string, b: string): number {
  const [x, y] = [fold(a), fold(b)]
  let row = Array.from({ length: y.length + 1 }, (_, j) => j)
  for (let i = 1; i <= x.length; i++) {
    const next = [i]
    for (let j = 1; j <= y.length; j++)
      next[j] = Math.min(
        (row[j] as number) + 1,
        (next[j - 1] as number) + 1,
        (row[j - 1] as number) + (x[i - 1] === y[j - 1] ? 0 : 1),
      )
    row = next
  }
  return row[y.length] as number
}

/**
 * Warn when a folder at the corpus root, holding record files and no schema file, is named like a
 * parent's type that `uses` does not give it: the same name, or one or two letters off. Its files
 * are narrative.
 */
function warnLikeParentType(c: Corpus, dir: string): void {
  const name = basename(dir)
  const near = (other: string): boolean => {
    const d = distance(name, other)
    return d === 0 || (d === 1 && name.length >= 4) || (d === 2 && name.length >= 8)
  }
  for (const [prefix, parent] of c.parents)
    for (const type of parent.types.values())
      if (near(type.name)) {
        warn(
          c,
          'folder_like_parent_type',
          dir,
          '(folder)',
          `named like ${prefix}/${type.name}, but has no schema file and is not in uses, so its files are not records`,
        )
        return
      }
}

/** Where `ref` sits in its schema. */
const refPlace = (ref: Ref): Path =>
  ref.path.flatMap((name, i) => ['properties', name, ...(ref.lists[i] ? ['items'] : [])])

/** Resolve each type's `x-ref` names. */
function linkRefs(c: Corpus): void {
  for (const type of c.types.values())
    for (const ref of type.refs) {
      const targets: Type[] = []
      for (const name of ref.types) {
        const target = lookupType(c, name)
        if (target !== undefined && 'problem' in target)
          fail(
            c,
            'type_unresolved',
            type.schemaFile,
            ref.field,
            `x-ref ${target.problem}`,
            refPlace(ref),
          )
        else if (target !== undefined) targets.push(target)
      }
      // A name that names no type is an error above, so the field's values are not checked.
      if (targets.length === ref.types.length) ref.targets = targets
    }
}

/** Resolve each type's `x-extends` and `x-ref` names, and break `x-extends` cycles. */
function linkTypes(c: Corpus): void {
  for (const type of c.types.values()) {
    if (type.extendsName !== undefined) {
      const base = lookupType(c, type.extendsName, true)
      if (base !== undefined && 'problem' in base)
        fail(c, 'type_unresolved', type.schemaFile, 'x-extends', base.problem)
      else type.base = base
    }
  }
  // A corpus in place may not have its types yet, so `finish` resolves these.
  if (c.inPlace.size === 0) linkRefs(c)
  // Only local types can form a cycle: a parent never extends its child.
  const cyclic = [...c.types.values()].filter(
    (t) => t.base !== undefined && chain(t.base).includes(t),
  )
  for (const type of cyclic) {
    const names = [...chain(type), type].map((t) => t.name)
    fail(c, 'type_cycle', type.schemaFile, 'x-extends', `cycle: ${names.join(' → ')}`)
  }
  for (const type of cyclic) type.base = undefined
}

export const asMap = (v: unknown): Data =>
  v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Data) : {}

/** The top-level field names and field patterns `type` and every type up its chain declare. */
function mergedFields(type: Type): { names: Set<string>; patterns: Set<string> } {
  const names = new Set<string>()
  const patterns = new Set<string>()
  for (const t of chain(type)) {
    for (const k of Object.keys(asMap(t.schema?.['properties']))) names.add(k)
    for (const k of Object.keys(asMap(t.schema?.['patternProperties']))) patterns.add(k)
  }
  return { names, patterns }
}

/**
 * `type`'s schema, flattened: its top-level `properties` and `patternProperties` also hold each
 * one a type up its chain declares, as `true`, unless it declares that one itself. So a closing
 * `additionalProperties` or `unevaluatedProperties` at its root admits the inherited fields. Their
 * rules come from the schemas of the types that declare them, which a record also passes.
 */
export function flattened(type: Type): Data {
  const schema = type.schema ?? {}
  if (type.base === undefined) return schema
  const flat: Data = { ...schema }
  for (const key of ['properties', 'patternProperties']) {
    const own = schema[key]
    // A value that is not a mapping is left for Ajv to reject.
    if (own !== undefined && own !== asMap(own)) continue
    const merged: Data = {}
    for (const t of chain(type).slice(1).reverse())
      for (const k of Object.keys(asMap(t.schema?.[key]))) merged[k] = true
    if (Object.keys(merged).length > 0) flat[key] = { ...merged, ...asMap(own) }
  }
  return flat
}

/**
 * Whether a schema closes its root to the fields its root `properties` and `patternProperties`
 * declare. `unevaluatedProperties: false` also admits fields evaluated in `allOf` or a `$ref`,
 * so it is not counted.
 */
const closes = (schema: Data | undefined): boolean => schema?.['additionalProperties'] === false

/**
 * How corpus `from` names `type`: its name, `<prefix>/<name>` for a type of a corpus it extends or
 * references, or the chain of prefixes through references, such as `b/c/<name>`.
 */
export function typeLabel(type: Type, from: Corpus): string {
  if (sameCorpus(type.corpus, from)) return type.name
  const prefix = [...from.parents].find(([, p]) => sameCorpus(p, type.corpus))?.[0]
  if (prefix !== undefined) return `${prefix}/${type.name}`
  // Through references, by the shortest chain.
  const seen = new Set<Corpus>([from])
  const queue: [Corpus, string[]][] = [[from, []]]
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const [k, path] = next
    for (const [p, ref] of k.references) {
      if (sameCorpus(ref, type.corpus)) return [...path, p, type.name].join('/')
      if (!seen.has(ref)) {
        seen.add(ref)
        queue.push([ref, [...path, p]])
      }
    }
  }
  return `${type.corpus.name}/${type.name}`
}

/**
 * Report each field `type` declares that a type up its chain closes with
 * `additionalProperties: false`: no record could hold it, since the record must also pass that
 * type's schema.
 */
function closedAbove(type: Type): void {
  // The furthest closed type admits the fewest fields.
  const closed = chain(type)
    .slice(1)
    .reverse()
    .find((t) => closes(t.schema))
  if (closed === undefined) return
  const { names, patterns } = mergedFields(closed)
  const matches = (field: string): boolean =>
    [...patterns].some((p) => {
      try {
        return new RegExp(p, 'u').test(field)
      } catch {
        return false
      }
    })
  for (const field of Object.keys(asMap(type.schema?.['properties'])))
    if (!names.has(field) && !matches(field))
      fail(
        type.corpus,
        'field_closed_by_parent',
        type.schemaFile,
        ['properties', field],
        `${typeLabel(closed, type.corpus)} closes its fields, so no record can hold this one`,
      )
}

/**
 * The record folders under a type folder, each with its record file: each folder below it that
 * holds a file named after the folder, such as `methods/Survey/Survey.md`, or named as the type's
 * `x-record-file` says. A record folder inside another one is an error, and its files belong to the
 * outer record.
 */
function recordFolders(c: Corpus, type: Type, dirs: string[]): Map<string, string> {
  const found = new Map<string, string>()
  const declared = recordFileOf(type)
  for (const dir of dirs) {
    if (!dir.startsWith(`${type.dir}/`) || inNarrative(type.dir, `${dir}/x`)) continue
    const name = basename(dir)
    const files = RECORD_EXTENSIONS.map((ext) => `${dir}/${name}${ext}`)
    if (declared !== undefined && !files.includes(`${dir}/${declared}`))
      files.push(`${dir}/${declared}`)
    const held = files.filter((f) => c.files.has(f))
    const file = held[0]
    if (file === undefined) continue
    // `dirs` is sorted, so an outer folder comes before the folders inside it.
    const outer = [...found.keys()].find((f) => dir.startsWith(`${f}/`))
    if (outer !== undefined) {
      // A folder holding only the x-record-file, such as a README, is the outer record's.
      if (held.some((f) => f !== `${dir}/${declared}`))
        fail(
          c,
          'record_folder_nested',
          dir,
          '(folder)',
          `a record folder must not sit inside record folder ${outer}`,
        )
      continue
    }
    found.set(dir, file)
    for (const f of held.slice(1))
      fail(
        c,
        'record_file_duplicate',
        f,
        '(file)',
        `a record folder holds one record file, and ${file} is one`,
      )
  }
  return found
}

/**
 * A hint for a file that fails as a record but may be supporting data outside a record folder:
 * one in a subfolder with no record file, a .yml file, or a non-.md file in a type folder whose
 * top-level record files are mostly .md. Empty for any other file. Append it to one error per file.
 * It stays on the error's line, so an error is still one line.
 *
 * @param folder the record folder whose record `file` is, if any; a defined value means no hint.
 * @param declared the type's `x-record-file`, if set.
 * @param extensions the record extensions the corpus's `formats` allow.
 * @param mostlyMd whether most of the type folder's top-level record files are .md.
 */
function strayHint(
  type: Type,
  file: string,
  folder: string | undefined,
  declared: string | undefined,
  extensions: string[],
  mostlyMd: boolean,
): string {
  if (folder !== undefined) return ''
  const dir = posix.dirname(file)
  const ext = extname(file).toLowerCase()
  const yml = ext === '.yml'
  const out = 'To keep it out of the corpus, move it under a folder starting with _.'
  if (dir !== type.dir) {
    const name = basename(dir)
    const preferred = preferredExtension(extensions)
    const record = declared ?? `${name}${preferred}`
    const add = `add ${dir}/${record}${declared === undefined ? ' (or set x-record-file)' : ''}`
    const keep = yml ? `rename it to .yaml and ${add}` : add
    return `; not a record folder: ${name}/ has no ${record}. To keep it with one record, ${keep}. ${out}`
  }
  if (yml)
    return `; To keep it with a record, rename it to .yaml and move it into that record's folder. ${out}`
  if (ext !== '.md' && mostlyMd)
    return `; this ${ext.slice(1)} file sits in the ${type.dir}/ folder, whose records are mostly .md, so it may be supporting data. To keep it with one record, move it into that record's folder. ${out}`
  return ''
}

/**
 * Read a schema's `x-files`: a mapping with the keys `type`, `record` and `no-record`, each a list
 * of file patterns, or of mappings that give a pattern's files a schema. A level with a problem is
 * reported and left out, so its files are not checked.
 */
function readFileRules(c: Corpus, schemaFile: string, value: unknown): FileRules | undefined {
  const bad = (at: Path, message: string): void =>
    fail(c, 'file_rules_invalid', schemaFile, ['x-files', ...at], message)
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    bad(
      [],
      'must be a mapping with the keys type, record and no-record, each a list of file patterns',
    )
    return undefined
  }
  const rules: FileRules = {}
  for (const [key, list] of Object.entries(value)) {
    const level = FILE_LEVELS.find((l) => l === key)
    if (level === undefined) {
      bad([key], 'x-files holds only the keys type, record and no-record')
      continue
    }
    if (!Array.isArray(list)) {
      bad([key], 'must be a list of file patterns')
      continue
    }
    const before = c.errors.length
    const read = list.map((entry: unknown, i): FileRule | undefined => {
      const routed = entry !== null && typeof entry === 'object' && !Array.isArray(entry)
      const pattern: unknown = routed ? (entry as Data)['files'] : entry
      if (routed) {
        const { schema, ...rest } = entry as Data
        const other = Object.keys(rest).find((k) => k !== 'files')
        if (other !== undefined)
          bad([key, i, other], 'an entry holds only the keys files and schema')
        if (schema === null || typeof schema !== 'object' || Array.isArray(schema))
          bad([key, i, 'schema'], 'must be a JSON Schema, as a mapping')
      }
      const problem = typeof pattern === 'string' ? filePatternProblem(pattern) : 'must be a string'
      if (problem !== undefined) {
        bad(routed ? [key, i, 'files'] : [key, i], `a file pattern ${problem}`)
        return undefined
      }
      const matches = fileMatcher(pattern as string)
      return routed ? { matches, schemaAt: ['x-files', key, i, 'schema'] } : { matches }
    })
    const readable = read.filter((rule) => rule !== undefined)
    if (c.errors.length === before) rules[level] = readable
    else if (level === 'no-record') rules.readable = readable
  }
  return rules
}

/**
 * Compile the schemas in `type`'s `x-files`. Each one is read in place, so a `$ref` in it, such as
 * `#/$defs/item`, points into the type's own schema.
 */
function compileFileSchemas(type: Type): void {
  const routed = FILE_LEVELS.flatMap((level) => type.files?.[level] ?? []).filter(
    (rule) => rule.schemaAt !== undefined,
  )
  if (routed.length === 0) return
  // One of its own, so the type's `$id` stays apart from another type's.
  const ajv = newAjv()
  ajv.addSchema(type.schema as Data, 'type')
  for (const rule of routed) {
    const at = rule.schemaAt as Path
    try {
      ajv.validateSchema(valueAt(type.schema, at) as Data, true)
      // Ajv gives no validator of its own for a `$ref` to the whole schema.
      const found = ajv.getSchema(`type#/${at.join('/')}`) ?? ajv.getSchema('type')
      if (found !== undefined) rule.validate = found as ValidateFunction
    } catch (e) {
      const why = oneLine((e as Error).message)
      fail(type.corpus, 'schema_invalid', type.schemaFile, at, why)
    }
  }
}

/**
 * The folders under `type`'s folder that hold no record, as `x-files.no-record` allows: each one
 * with no record folder at or below it and at least one file, all of them files that the list of
 * every type up the chain that has one names. Empty when none has. A folder inside one is part of it.
 */
function noRecordFolders(
  type: Type,
  files: string[],
  dirs: string[],
  folders: Map<string, string>,
): string[] {
  const lists = chain(type).flatMap((t) => {
    const list = t.files?.['no-record'] ?? t.files?.readable
    return list === undefined ? [] : [list]
  })
  if (lists.length === 0) return []
  const own = files.filter((f) => f.startsWith(`${type.dir}/`))
  const found: string[] = []
  // `dirs` is sorted, so an outer folder comes before the folders inside it.
  for (const dir of dirs) {
    if (!dir.startsWith(`${type.dir}/`) || inNarrative(type.dir, `${dir}/x`)) continue
    if (found.some((f) => dir.startsWith(`${f}/`))) continue
    const under = `${dir}/`
    if ([...folders.keys()].some((f) => under.startsWith(`${f}/`) || f.startsWith(under))) continue
    const held = own.filter((f) => f.startsWith(under)).map((f) => f.slice(under.length))
    if (held.length > 0 && held.every((f) => lists.every((l) => l.some((r) => r.matches(f)))))
      found.push(dir)
  }
  return found
}

/**
 * Check the other files under `type`'s folder against the `x-files` of each type up its chain:
 * every file that is not a record. A file under a record folder is that record's, and its path
 * starts at the record folder. So is one under a folder with no record that folder's. Any other
 * file is the type's, and its path starts at the type folder. A file must match an entry of every
 * type up the chain that lists the file's level, and pass the schema of each entry it matches.
 *
 * @param folders the type's record folders, each with its record file.
 * @param empty the type's folders with no record.
 */
function checkOtherFiles(
  c: Corpus,
  type: Type,
  files: string[],
  folders: Map<string, string>,
  empty: string[],
  schemaFiles: Set<string>,
): void {
  const types = chain(type).filter((t) => t.files !== undefined)
  if (types.length === 0) return
  const declared = recordFileOf(type)
  for (const file of files) {
    if (!file.startsWith(`${type.dir}/`) || schemaFiles.has(file)) continue
    const inside = (f: string): boolean => file.startsWith(`${f}/`)
    const owner = [...folders.keys()].find(inside)
    if (owner !== undefined && folders.get(owner) === file) continue
    const folder = owner ?? empty.find(inside)
    const ext = extname(file)
    if (folder === undefined) {
      // Outside a record folder and a narrative folder, a file with a record extension is a
      // record, or is already an error as one.
      const documentsType = declared !== undefined && file === `${type.dir}/${declared}`
      if (
        !inNarrative(type.dir, file) &&
        !documentsType &&
        (RECORD_EXTENSIONS.includes(ext.toLowerCase()) || ext.toLowerCase() === '.yml')
      )
        continue
    }
    const level: FileLevel =
      owner !== undefined ? 'record' : folder !== undefined ? 'no-record' : 'type'
    const path = file.slice((folder ?? type.dir).length + 1)
    const lists = types.flatMap((t) => {
      const list = t.files?.[level]
      return list === undefined ? [] : [{ t, matched: list.filter((r) => r.matches(path)) }]
    })
    const refused = lists.find(({ matched }) => matched.length === 0)?.t
    if (refused !== undefined) {
      fail(
        c,
        'file_not_allowed',
        file,
        '(file)',
        `matches no pattern in x-files.${level} of type ${typeLabel(refused, c)}`,
      )
      continue
    }
    const routed = lists.flatMap(({ matched }) => matched).filter((r) => r.schemaAt !== undefined)
    if (routed.length === 0) continue
    if (!RECORD_EXTENSIONS.includes(ext)) {
      fail(
        c,
        'file_not_data',
        file,
        '(file)',
        `x-files.${level} gives it a schema, but only a .md, .yaml or .json file holds data`,
      )
      continue
    }
    const { data } = readFile(c, file)
    if (data !== undefined)
      reportFailures(
        c,
        file,
        data,
        routed.flatMap((r) => r.validate ?? []),
      )
  }
}

/**
 * Check each type's records: the .md, .yaml and .json files under its folder, at any depth. In a
 * record folder only its record file is a record. The folder's other files belong to it. A folder
 * that `x-files.no-record` accepts holds none.
 * A record passes its type's schema and the schema of every type up its `x-extends` chain.
 */
function readRecords(
  c: Corpus,
  files: string[],
  dirs: string[],
  extensions: string[],
  schemaFiles: Set<string>,
): void {
  for (const type of c.types.values()) {
    const ids = type.ids
    const folders = recordFolders(c, type, dirs)
    const empty = noRecordFolders(type, files, dirs, folders)
    checkOtherFiles(c, type, files, folders, empty, schemaFiles)
    const types = chain(type)
    const declared = recordFileOf(type)
    const top = files.filter(
      (f) =>
        posix.dirname(f) === type.dir &&
        !f.includes('.schema.') &&
        RECORD_EXTENSIONS.includes(extname(f).toLowerCase()),
    )
    const md = top.filter((f) => extname(f).toLowerCase() === '.md').length
    const mostlyMd = md > top.length - md
    for (const file of files) {
      if (!file.startsWith(`${type.dir}/`) || schemaFiles.has(file)) continue
      if (inNarrative(type.dir, file)) continue
      // The type folder's own record-file name documents the type.
      if (declared !== undefined && file === `${type.dir}/${declared}`) continue
      if (empty.some((f) => file.startsWith(`${f}/`))) continue
      const folder = [...folders.keys()].find((f) => file.startsWith(`${f}/`))
      if (folder !== undefined && folders.get(folder) !== file) continue
      const ext = extname(file)
      const lower = ext.toLowerCase()
      if (lower === '.yml') {
        fail(
          c,
          'record_extension_invalid',
          file,
          '(file)',
          `use the .yaml extension${strayHint(type, file, folder, declared, extensions, mostlyMd)}`,
        )
        continue
      }
      if (!RECORD_EXTENSIONS.includes(lower)) continue
      if (ext !== lower) {
        fail(c, 'record_extension_invalid', file, '(file)', `use the lower-case ${lower} extension`)
        continue
      }
      if (!extensions.includes(ext)) {
        fail(
          c,
          'record_format_not_allowed',
          file,
          'format',
          `${ext.slice(1)} is not in the corpus's formats${strayHint(type, file, folder, declared, extensions, mostlyMd)}`,
          [],
        )
        continue
      }
      const name = folder === undefined ? stem(file) : basename(folder)
      const derived = idOf(types, name)
      const id = derived ?? name
      const record: RecordFile = { type, id, name, folder, valid: false }
      c.recordFiles.set(file, record)
      let problem = idProblem(id)
      if (problem !== undefined) fail(c, 'id_invalid', file, 'id', `"${id}" ${problem}`, [])
      else if (derived === undefined) {
        problem = 'matches no x-id-pattern'
        for (const t of types)
          if (t.idPattern !== undefined && !t.idPattern.test(id))
            fail(
              c,
              'id_pattern_mismatch',
              file,
              'id',
              `"${id}" does not match x-id-pattern ${t.idPattern.source}`,
              [],
            )
      }
      const other = ids.get(fold(id))
      if (other !== undefined) fail(c, 'id_duplicate', file, 'id', `"${id}" is also ${other}`, [])
      else ids.set(fold(id), file)
      if (fold(name) !== fold(id) && !type.stems.has(fold(name))) type.stems.set(fold(name), file)

      const before = c.errors.length
      const data = readChecked(c, file)
      if (data === undefined) {
        // readChecked pushes at most one error, for this file.
        const failed = c.errors.length > before ? c.errors.at(-1) : undefined
        if (failed !== undefined)
          failed.message += strayHint(type, file, folder, declared, extensions, mostlyMd)
        continue
      }
      const stated = data['id']
      let wrongId = false
      if (
        stated !== undefined &&
        problem === undefined &&
        (typeof stated !== 'string' || fold(stated) !== fold(id))
      ) {
        wrongId = true
        fail(c, 'id_mismatch', file, 'id', `must be the record's id, "${id}"`)
      }
      const failed = reportFailures(
        c,
        file,
        data,
        types.flatMap((t) => t.validate ?? []),
        () => strayHint(type, file, folder, declared, extensions, mostlyMd),
      )
      if (!failed && problem === undefined && other === undefined && !wrongId) {
        type.records.set(id, { file, data })
        record.valid = true
      }
    }
  }
}

/**
 * A file in the corpus, a problem, or undefined for a link not checked (a URL, or within the file).
 * A file under `_references/<prefix>/` sits in the referenced corpus `owner`, at `at` in it.
 * `bare` marks a wikilink that holds no path to its file, found by name: a warning, which
 * `validate --fix` rewrites. `unloaded` names a referenced corpus that did not load: its
 * `references` entry is already an error, so the link is not checked.
 */
type Resolution =
  | { file: string; owner?: Corpus; at?: string; bare?: true }
  | { problem: string; code: ProblemCode; warn?: true }
  | { unloaded: string }
  | undefined

const BETWEEN_CORPORA =
  'leaves the corpus; to link to another corpus, name it in references, and link into its copy or, with in-place, straight to its files'

/** Where `link`, held by `from`, points in the corpus. */
function resolve(c: Corpus, from: string, link: Link): Resolution {
  if (link.kind === 'wiki') {
    const wiki = `[[${link.target}]]`
    if (link.target.startsWith('/'))
      return { problem: `${wiki}: links in a corpus must be relative`, code: 'link_absolute' }
    const byPath = wikiPath(c, from, link.target, wiki)
    if (byPath !== undefined) return byPath
    const r = bareName(c, link.target, wiki)
    return r !== undefined && 'file' in r ? { ...r, bare: true } : r
  }
  const dest = link.target
  if (dest === '' || /^[a-z][a-z0-9+.-]*:/i.test(dest)) return undefined
  if (dest.startsWith('/'))
    return { problem: `${dest}: links in a corpus must be relative`, code: 'link_absolute' }
  let path: string
  try {
    path = decodeURIComponent(dest)
  } catch {
    return { problem: `${dest}: bad percent-encoding`, code: 'link_encoding_invalid' }
  }
  const joined = posix.normalize(posix.join(posix.dirname(from), path)).replace(/\/$/, '')
  const outside = joined === '..' || joined.startsWith('../')
  if (outside || c.nested.some((n) => joined === n || joined.startsWith(`${n}/`)))
    return (
      intoPlace(c, joined, dest) ?? {
        problem: `${dest}: ${BETWEEN_CORPORA}`,
        code: 'link_leaves_corpus',
        warn: true,
      }
    )
  if (joined === REFERENCES || joined.startsWith(`${REFERENCES}/`)) return intoCopy(c, joined, dest)
  const key = joined.normalize('NFC')
  const file = c.filesByNfc.get(key)
  if (file !== undefined) return { file }
  if (key === '.' || c.dirsByNfc.has(key)) return { file: joined }
  if (joined.split('/').some(skipped))
    return {
      problem: `${dest}: leaves the corpus, which excludes dot paths and node_modules`,
      code: 'link_leaves_corpus',
      warn: true,
    }
  return { problem: `${dest}: no such file`, code: 'link_broken' }
}

/**
 * Where a wikilink whose target is a path relative to `from` points, as a Markdown link resolves,
 * with the same case. A record's extension may be left out. Undefined when the target is no such
 * path, so it is a bare name.
 */
function wikiPath(c: Corpus, from: string, target: string, wiki: string): Resolution {
  if (target.trim() === '') return undefined
  const joined = posix.normalize(posix.join(posix.dirname(from), target)).replace(/\/$/, '')
  const outside = joined === '..' || joined.startsWith('../')
  const tries = [joined, ...RECORD_EXTENSIONS.map((ext) => `${joined}${ext}`)]
  if (outside || c.nested.some((n) => joined === n || joined.startsWith(`${n}/`))) {
    const found = tries.map((t) => intoPlace(c, t, wiki, true))
    return (
      found.find((r) => r !== undefined && 'file' in r) ??
      found[0] ?? {
        problem: `${wiki}: ${BETWEEN_CORPORA}`,
        code: 'link_leaves_corpus',
        warn: true,
      }
    )
  }
  if (joined === REFERENCES || joined.startsWith(`${REFERENCES}/`)) {
    const [, prefix, ...rest] = joined.split('/')
    const ref = prefix === undefined ? undefined : c.references.get(prefix)
    // A parent's prefix, or one no key declares, is the Markdown link's problem.
    if (ref === undefined) return intoCopy(c, joined, wiki)
    if (rest[0] === REFERENCES)
      return {
        problem: `${wiki}: reaches into ${prefix}'s own references; a wikilink reaches only this corpus and the corpora it references directly, and the id form reaches any depth`,
        code: 'link_beyond_reach',
      }
    const inner = tries.find((t) =>
      ref.filesByNfc.has(t.split('/').slice(2).join('/').normalize('NFC')),
    )
    return inner === undefined
      ? { problem: `${wiki}: no such file in ${prefix}`, code: 'link_broken' }
      : intoCopy(c, inner, wiki)
  }
  for (const t of tries) {
    const file = c.filesByNfc.get(t.normalize('NFC'))
    if (file !== undefined) return { file }
  }
  if (joined.split('/').some(skipped))
    return {
      problem: `${wiki}: leaves the corpus, which excludes dot paths and node_modules`,
      code: 'link_leaves_corpus',
      warn: true,
    }
  return undefined
}

/**
 * The file a bare-name wikilink names: by path suffix among the files a wikilink reaches, then, for
 * a target with no `/`, by the id or file name of a record it reaches. Names match ignoring case
 * and Unicode composition.
 */
function bareName(c: Corpus, target: string, wiki: string): Resolution {
  const found = matchWikilink(target, c.wikilinks)
  const one = found[0]
  if (found.length === 1 && one !== undefined)
    return one.startsWith(`${REFERENCES}/`)
      ? intoCopy(c, one, wiki)
      : (intoPlace(c, one, wiki) ?? { file: one })
  if (found.length > 1)
    return { problem: `${wiki}: ambiguous, matches ${found.join(', ')}`, code: 'link_ambiguous' }
  if (matchWikilink(target, c.nestedWikilinks).length > 0)
    return { problem: `${wiki}: ${BETWEEN_CORPORA}`, code: 'link_leaves_corpus', warn: true }
  const name = target.trim()
  if (name === '' || name.includes('/'))
    return { problem: `${wiki}: no file matches`, code: 'link_broken' }
  const byId = recordsById(c, undefined, name, true)
  const record = byId[0]
  if (byId.length > 1)
    return {
      problem: `${wiki}: ambiguous, the id of ${byId.map((r) => r.label).join(', ')}`,
      code: 'link_ambiguous',
    }
  if (record !== undefined)
    return record.via === undefined
      ? { file: record.file }
      : c.inPlace.has(record.via)
        ? intoPlace(c, pathFrom(c, record.corpus, record.file), wiki)
        : intoCopy(c, `${REFERENCES}/${record.via}/${record.file}`, wiki)
  const far = tooFar(c, undefined, name)
  return {
    problem: `${wiki}: ${far ?? 'no file matches'}`,
    code: far === undefined ? 'link_broken' : 'link_beyond_reach',
  }
}

/**
 * Where `path`, from the root of `c` and with `/`, points in a corpus that `c` references in place,
 * or undefined when it points into none, or into `c` itself. `filesOnly` leaves out folders, which a
 * wikilink cannot name.
 */
function intoPlace(c: Corpus, path: string, dest: string, filesOnly = false): Resolution {
  if (c.inPlace.size === 0) return undefined
  const abs = resolvePath(c.real, path)
  const holders = [...c.inPlace].flatMap((prefix) => {
    const ref = c.references.get(prefix)
    const holds = ref !== undefined && (abs === ref.real || abs.startsWith(ref.real + sep))
    return holds ? [{ prefix, ref }] : []
  })
  // One can sit inside another, so the innermost holds the file.
  const at = holders.sort((a, b) => b.ref.real.length - a.ref.real.length)[0]
  if (at === undefined) return undefined
  // `c` can sit inside a corpus it references in place, and then its own files are its own.
  const own = abs === c.real || abs.startsWith(c.real + sep)
  if (own && c.real.length > at.ref.real.length) return undefined
  const { prefix, ref } = at
  const inner = relative(ref.real, abs).split(sep).join('/')
  const key = inner.normalize('NFC')
  const file = ref.filesByNfc.get(key)
  if (file !== undefined) return { file: path, owner: ref, at: file }
  if (!filesOnly && (inner === '' || ref.dirsByNfc.has(key)))
    return { file: path, owner: ref, at: inner === '' ? '.' : inner }
  const excluded =
    inner.split('/').some(skipped) ||
    [REFERENCES, ...ref.nested].some((n) => inner === n || inner.startsWith(`${n}/`))
  return excluded
    ? {
        problem: `${dest}: leaves ${prefix}, the corpus it points into`,
        code: 'link_leaves_corpus',
        warn: true,
      }
    : { problem: `${dest}: no such file in ${prefix}`, code: 'link_broken' }
}

/** A link to `path`, under `_references/` in `c`: it needs the copy it points into. */
function intoCopy(c: Corpus, path: string, dest: string): Resolution {
  const prefix = path.split('/')[1]
  if (prefix !== undefined && c.references.has(prefix) && !c.inPlace.has(prefix))
    c.linked.add(prefix)
  return intoReference(c, path, path, dest)
}

/**
 * Where `path`, under `_references/` in `c`, points in the corpus it names. The copy is not read:
 * the link resolves in the installed corpus, and `checkCopy` checks the copy.
 */
function intoReference(c: Corpus, path: string, file: string, dest: string): Resolution {
  const [, prefix, ...rest] = path.split('/')
  if (prefix === undefined) return { file }
  const ref = c.references.get(prefix)
  if (ref === undefined) {
    if (c.parents.has(prefix))
      return {
        problem: `${dest}: ${prefix} is in extends, which gives types only; name the corpus in references to link to its files`,
        code: 'link_into_parent',
      }
    return c.declared.has(prefix)
      ? { unloaded: prefix }
      : {
          problem: `${dest}: ${REFERENCES}/${prefix} is not a reference; references declares no ${prefix}`,
          code: 'link_reference_unknown',
        }
  }
  if (c.inPlace.has(prefix))
    return {
      problem: `${dest}: ${prefix} is referenced in place, so it has no copy; link to its files in ${pathFrom(c, ref, '')}`,
      code: 'link_not_in_place',
    }
  const inner = rest.join('/')
  if (inner === REFERENCES || inner.startsWith(`${REFERENCES}/`)) {
    // The link must also be live in the corpus's own copy, which this corpus's copy repeats.
    const below = inner.slice(REFERENCES.length + 1)
    const copied = (f: string): boolean => f === below || f.startsWith(`${below}/`)
    if (below !== '' && !ref.referenceFiles.some(copied))
      return {
        problem: `${dest}: ${prefix} holds no copy of it; run corpus-schema sync in ${prefix}`,
        code: 'link_copy_missing',
      }
    return intoReference(ref, inner, file, dest)
  }
  const key = inner.normalize('NFC')
  const at = inner === '' ? '.' : ref.filesByNfc.get(key)
  if (at !== undefined) return { file, owner: ref, at }
  if (ref.dirsByNfc.has(key)) return { file, owner: ref, at: inner }
  return { problem: `${dest}: no such file in ${prefix}`, code: 'link_broken' }
}

/**
 * Calls `visit` with each string in `value`, the dotted field it sits in and its place. `skip` holds places
 * to leave out, each as its names and list indexes joined with `\0`; `at` is `value`'s place.
 */
function eachString(
  value: unknown,
  field: string,
  visit: (field: string, s: string, at: Path) => void,
  skip: ReadonlySet<string> = new Set(),
  at: (string | number)[] = [],
): void {
  if (skip.has(at.join('\0'))) return
  if (typeof value === 'string') visit(field, value, at)
  else if (Array.isArray(value))
    value.forEach((v, i) => eachString(v, field, visit, skip, [...at, i]))
  else if (value !== null && typeof value === 'object')
    for (const [k, v] of Object.entries(value))
      eachString(v, field === '' ? k : `${field}.${k}`, visit, skip, [...at, k])
}

/** The keywords whose strings are prose in a schema, and may hold links. */
const PROSE = new Set(['title', 'description', '$comment'])
/** The keywords whose values are data, not schemas, so a `title` in one is no keyword. */
const DATA_KEYWORDS = new Set(['const', 'default', 'enum', 'examples'])
/** The keywords that map names to schemas, so a key in one is a name, not a keyword. */
const NAMED_SCHEMAS = new Set([
  'properties',
  'patternProperties',
  '$defs',
  'definitions',
  'dependentSchemas',
])

/**
 * Calls `visit` with each string under a prose keyword in `node`, its dotted path and its place. `names` says
 * that the keys of `node` are names, not keywords.
 */
function eachProse(
  node: unknown,
  field: string,
  visit: (field: string, s: string, at: Path) => void,
  names = false,
  path: Path = [],
): void {
  if (node === null || typeof node !== 'object') return
  for (const [k, v] of Object.entries(node)) {
    const at = field === '' ? k : `${field}.${k}`
    const here = [...path, Array.isArray(node) ? Number(k) : k]
    if (!names && PROSE.has(k) && typeof v === 'string') visit(at, v, here)
    else if (names || !DATA_KEYWORDS.has(k))
      eachProse(v, at, visit, !names && NAMED_SCHEMAS.has(k), here)
  }
}

/** `node`, a schema or a part of one, without the strings that `eachProse` visits. */
export function withoutProse(node: unknown, names = false): unknown {
  if (Array.isArray(node)) return node.map((v) => withoutProse(v))
  if (node === null || typeof node !== 'object') return node
  return Object.fromEntries(
    Object.entries(node)
      .filter(([k, v]) => names || !PROSE.has(k) || typeof v !== 'string')
      .map(([k, v]) =>
        !names && DATA_KEYWORDS.has(k)
          ? [k, v]
          : [k, withoutProse(v, !names && NAMED_SCHEMAS.has(k))],
      ),
  )
}

/** The places in `data`, `file`'s record, of values that refer by id or wikilink, not by link. */
function idPlaces(c: Corpus, file: string, data: Data): (string | number)[][] {
  const type = c.recordFiles.get(file)?.type
  if (type === undefined) return []
  return chain(type)
    .flatMap((t) => t.refs)
    .filter((r) => r.form !== 'link')
    .flatMap((r) => refValues(data, r).map((v) => v.at))
}

const valueAt = (data: unknown, at: (string | number)[]): unknown =>
  at.reduce<unknown>(
    (n, k) => (n === null || typeof n !== 'object' ? undefined : (n as Data)[k]),
    data,
  )

/** Check every link in the checked files, and every `x-ref` field. */
function checkLinks(c: Corpus): void {
  const report = (file: string, field: string, at: Path, r: Resolution, link: Link): void => {
    if (r !== undefined && 'problem' in r)
      (r.warn ? warn : fail)(c, r.code, file, field, r.problem, at)
    else if (r !== undefined && 'bare' in r)
      warn(
        c,
        'link_bare_name',
        file,
        field,
        `[[${link.target}]] is a bare name, not a path from this file; validate --fix rewrites it`,
        at,
      )
  }
  for (const [file, { text, data }] of c.checked) {
    if (extname(file) === '.md') {
      const isRecord = c.recordFiles.has(file)
      for (const link of extractLinks(split(text).body)) {
        const r = resolve(c, file, link)
        report(file, 'body', [], r, link)
        const to = isRecord ? recordAt(c, r) : undefined
        if (to !== undefined) c.links.push({ file, link, to })
      }
    }
    const visit = (field: string, s: string, at: Path): void => {
      for (const link of extractLinks(s)) report(file, field, at, resolve(c, file, link), link)
    }
    // A schema's links sit only in its prose: a pattern or an enum value is not text.
    if (c.schemaFiles.has(file)) {
      eachProse(data ?? {}, '', visit)
      continue
    }
    // A value that refers by id holds no link: its x-ref check reads it.
    const byId = new Set(idPlaces(c, file, data ?? {}).map((at) => at.join('\0')))
    eachString(data ?? {}, '', visit, byId)
  }

  const refsOf = new Map<Type, Ref[]>()
  for (const [file, record] of c.recordFiles) {
    const data = c.checked.get(file)?.data
    if (data === undefined) continue
    let refs = refsOf.get(record.type)
    if (refs === undefined) {
      refs = chain(record.type).flatMap((t) => t.refs)
      refsOf.set(record.type, refs)
    }
    for (const ref of refs) {
      for (const { at, value: v } of refValues(data, ref)) {
        const found: FoundRef = {
          file,
          ref,
          at,
          value: v,
          to: undefined,
          why: undefined,
        }
        c.refs.push(found)
        // A name that names no type is an error at the schema, so the value is not checked.
        if (ref.targets === undefined) {
          found.why = 'its x-ref names a type that does not resolve'
          continue
        }
        const r = resolveRef(c, file, ref, ref.targets, v)
        if ('to' in r) found.to = r.to
        else found.why = r.problem
        // An invalid record's references are still resolved, for loadCorpus, but not reported.
        if (!record.valid) continue
        if ('problem' in r && !r.reported) fail(c, r.code, file, refLabel(found), r.problem, at)
        if ('to' in r && r.via !== undefined && !c.inPlace.has(r.via)) c.linked.add(r.via)
      }
    }
  }
}

/**
 * Where a value sits, for an error line: its property names, and the index of each list entry
 * before the last name. `hasEvidenceLines.0.hasEvidenceItems` for the value at
 * `hasEvidenceLines.0.hasEvidenceItems.1`; a top-level field is its own name.
 */
const refLabel = (f: FoundRef): string =>
  f.at.slice(0, f.ref.lists.at(-1) && typeof f.at.at(-1) === 'number' ? -1 : undefined).join('.')

/** The record file a resolved link points at, or undefined when it points at none. */
function recordAt(c: Corpus, r: Resolution): Found | undefined {
  if (r === undefined || !('file' in r)) return undefined
  const to = { corpus: r.owner ?? c, file: r.at ?? r.file }
  return to.corpus.recordFiles.has(to.file) ? to : undefined
}

/** The record one value of an `x-ref` field names, or why it names none. */
type RefResult =
  | {
      to: Found
      /** The prefix whose copy the value needs. */
      via?: string
    }
  | {
      problem: string
      code: ProblemCode
      /** The problem is no error of the field: the link's own check reports it, or its corpus did not load. */
      reported?: true
    }

/** `names` as a phrase: `a`, `a or b`, `a, b or c`. */
const anyOf = (names: string[]): string =>
  names.length === 1 ? (names[0] as string) : `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`

/** `[[<id>]]` or `[[<id>|<text>]]`, with no path, heading or block. */
const WIKI_ID = /^\[\[([^[\]|#^/\\]+)(?:\|[^[\]]*)?\]\]$/

/** The record one value of an `x-ref` field names, or why it names none it may. */
function resolveRef(c: Corpus, file: string, ref: Ref, targets: Type[], v: unknown): RefResult {
  // Named as this corpus names them: a parent type's own x-ref names a type in its own corpus.
  const of = `of type ${anyOf(ref.corpus === c ? ref.types : targets.map((t) => typeLabel(t, c)))}`
  if (ref.form !== 'link') {
    const id =
      typeof v !== 'string' ? undefined : ref.form === 'id' ? v : WIKI_ID.exec(v.trim())?.[1]
    if (id === undefined)
      return {
        code: 'ref_value_invalid',
        problem:
          ref.form === 'id'
            ? 'must be the id of a record, such as "T-0012"'
            : 'must be a wikilink to a record id, such as "[[T-0012]]", quoted in YAML',
      }
    const found = recordsById(c, targets, id, ref.form === 'wikilink')
    const far = found.length === 0 && ref.form === 'wikilink' ? tooFar(c, targets, id) : undefined
    if (far !== undefined) return { problem: `"${id}" ${far}`, code: 'ref_beyond_reach' }
    const one = found[0]
    if (one === undefined)
      return { problem: `"${id}" is not the id of a record ${of}`, code: 'ref_unresolved' }
    if (found.length > 1)
      return {
        code: 'ref_ambiguous',
        problem: `"${id}" matches more than one record: ${found.map((f) => f.label).join(', ')}`,
      }
    const to = { corpus: one.corpus, file: one.file }
    // Obsidian resolves a wikilink to a referenced record in the copy, so it needs the copy.
    return ref.form === 'wikilink' && one.via !== undefined ? { to, via: one.via } : { to }
  }
  const links = typeof v === 'string' ? extractLinks(v.trim()) : []
  const link = links[0]
  if (links.length !== 1 || link === undefined || link.end - link.start !== String(v).trim().length)
    return { problem: 'must be one link, such as "[Name](Name.md)"', code: 'ref_value_invalid' }
  const r = resolve(c, file, link)
  if (r !== undefined && 'unloaded' in r)
    return { problem: `${r.unloaded} did not load`, code: 'source_unresolved', reported: true }
  // A URL or a link to a heading in this file.
  if (r === undefined)
    return { problem: `must link to the file of a record ${of}`, code: 'ref_target_invalid' }
  if ('problem' in r)
    return r.warn
      ? {
          problem: `must link to a record ${of} in this corpus or one it references`,
          code: 'ref_target_invalid',
        }
      : { problem: r.problem, code: r.code, reported: true }
  const to = { corpus: r.owner ?? c, file: r.at ?? r.file }
  const at = to.corpus.recordFiles.get(to.file)?.type
  return targets.some((t) => isA(at, t))
    ? { to }
    : { problem: `${r.file} is not a record ${of}`, code: 'ref_target_invalid' }
}

/**
 * The records whose id folds to `id`'s, among the records of `targets` and of the types that
 * extend them, in `c` and every corpus it references, at any depth, or only those it references
 * directly when `direct`, as a wikilink reaches. A record is one record however many copies reach
 * it: its identity is its corpus's identity, its type and its id. Each one is kept as found
 * through the shortest chain of references, so a direct reference wins. `via` is the first prefix
 * of that chain, or undefined for a record of `c`. A referenced record is labelled with the chain,
 * such as `org/principles/Be Kind.md`.
 */
function recordsById(c: Corpus, targets: Type[] | undefined, id: string, direct = false): ById[] {
  const key = fold(id)
  const found = new Map<string, ById>()
  const seen = new Set<Corpus>([c])
  // Breadth first, so the first copy of a record found has the shortest chain.
  const queue: [Corpus, string[]][] = [[c, []]]
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const [k, path] = next
    for (const type of k.types.values()) {
      const file = type.ids.get(key) ?? type.stems.get(key)
      if (file === undefined) continue
      // One file of one corpus is one record, so its path stands for its type and id.
      const identity = `${k.identity ?? k.real}\0${file}`
      if ((targets === undefined || targets.some((t) => isA(type, t))) && !found.has(identity))
        found.set(identity, { label: [...path, file].join('/'), via: path[0], corpus: k, file })
    }
    if (direct && path.length > 0) continue
    for (const [prefix, ref] of k.references)
      if (!seen.has(ref)) {
        seen.add(ref)
        queue.push([ref, [...path, prefix]])
      }
  }
  return [...found.values()]
}

/** A record found by id. */
interface ById {
  label: string
  /** The first prefix of the chain to the record, or undefined for this corpus. */
  via: string | undefined
  corpus: Corpus
  file: string
}

/**
 * Why a wikilink to `id` that names no record within reach fails, when it names a record of a
 * corpus further away than a direct reference. Undefined otherwise.
 */
function tooFar(c: Corpus, targets: Type[] | undefined, id: string): string | undefined {
  const far = recordsById(c, targets, id)
  if (far.length === 0) return undefined
  return `names ${far.map((r) => r.label).join(', ')}, beyond a direct reference; a wikilink reaches only this corpus and the corpora it references directly, and the id form reaches any depth`
}

/**
 * Whether a record of `type` counts as a record of `target`: `target` is in its chain, by
 * identity, so two installed copies of one package give one type.
 */
const isA = (type: Type | undefined, target: Type | undefined): boolean =>
  type !== undefined && target !== undefined && chain(type).some((t) => sameType(t, target))

const COPY_LINES = 10

/**
 * Check `_references/`: each `<prefix>/` folder in it, and each one a checked file links into,
 * holds exactly the files of the installed corpus, byte for byte. Reports up to COPY_LINES files
 * per reference.
 */
function checkCopy(c: Corpus): void {
  const sync = 'run corpus-schema sync'
  const present = new Map<string, string[]>()
  for (const f of c.referenceFiles) {
    const slash = f.indexOf('/')
    const prefix = slash < 0 ? f : f.slice(0, slash)
    const list = present.get(prefix) ?? []
    list.push(slash < 0 ? '' : f.slice(slash + 1))
    present.set(prefix, list)
  }
  for (const prefix of [...new Set([...present.keys(), ...c.linked])].sort()) {
    const here = `${REFERENCES}/${prefix}`
    const ref = c.references.get(prefix)
    if (ref === undefined) {
      // A reference that did not load is already an error at its references entry.
      if (!c.declared.has(prefix) || c.parents.has(prefix))
        fail(c, 'copy_unexpected', here, '(copy)', `${prefix} is not in references; ${sync}`)
      continue
    }
    if (c.inPlace.has(prefix)) {
      const why = `${prefix} is referenced in place, so it has no copy`
      fail(c, 'copy_unexpected', here, '(copy)', `${why}; ${sync}`)
      continue
    }
    const copy = new Set(present.get(prefix) ?? [])
    if (copy.size === 0) {
      fail(c, 'copy_missing', here, '(copy)', `missing, and a file links into it; ${sync}`)
      continue
    }
    const expected = copyFiles(ref)
    const found: Parameters<typeof finding>[] = []
    const differs = (code: ProblemCode, f: string, why: string): void => {
      found.push([code, `${here}/${f}`, '(copy)', `${why}; ${sync}`])
    }
    for (const f of expected)
      if (!copy.has(f)) differs('copy_missing', f, 'missing')
      else if (!sameBytes(join(ref.root, f), join(c.root, here, f)))
        differs('copy_stale', f, 'differs from the installed corpus')
    const wanted = new Set(expected)
    for (const f of copy)
      if (!wanted.has(f)) differs('copy_unexpected', f, 'not in the installed corpus')
    for (const p of found.slice(0, COPY_LINES)) fail(c, ...p)
    if (found.length > COPY_LINES)
      fail(
        c,
        'copy_more',
        here,
        '(copy)',
        `${found.length - COPY_LINES} more files differ; ${sync}`,
      )
  }
}

/**
 * The files `sync` copies from a referenced corpus, relative to its root: the corpus's own files
 * and the files of its `_references/`, so a chain of references carries through.
 */
export const copyFiles = (c: Corpus): string[] =>
  [...c.files, ...c.referenceFiles.map((f) => `${REFERENCES}/${f}`)].sort()

/**
 * Report each corpus identity that the graph of `c`, everything it extends and references at
 * any depth, holds at two versions, naming the chain of prefixes that brings in each.
 */
function checkVersions(c: Corpus, rootFile: string): void {
  const first = new Map<string, { version: string | undefined; chain: string }>()
  const seen = new Set<Corpus>([c])
  const queue: [Corpus, string[]][] = [[c, []]]
  const reported = new Set<string>()
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const [k, path] = next
    for (const [prefix, named] of [...k.parents, ...k.references]) {
      if (seen.has(named)) continue
      seen.add(named)
      const chain = [...path, prefix]
      queue.push([named, chain])
      // A local corpus is one folder, so one version.
      if (named.identity === undefined) continue
      const version = named.package?.version
      const before = first.get(named.identity)
      if (before === undefined) first.set(named.identity, { version, chain: chain.join('/') })
      else if (before.version !== version && !reported.has(named.identity)) {
        reported.add(named.identity)
        const v = (x: string | undefined): string => x ?? 'no version'
        fail(
          c,
          'version_conflict',
          rootFile,
          '(corpora)',
          `${named.identity} is at ${v(before.version)} as ${before.chain} and at ${v(version)} as ${chain.join('/')}; a corpus's graph holds one version of each corpus`,
        )
      }
    }
  }
}

/** The checks that need every corpus loaded: links, `x-ref` fields and the `_references/` copy. */
export function check(c: Corpus): void {
  checkLinks(c)
  checkCopy(c)
}

/** `value` with each link in its strings replaced by one marker, to compare data across a fix. */
function withoutLinks(value: unknown): unknown {
  if (typeof value === 'string') {
    let out = value
    for (const l of extractLinks(value).reverse())
      out = `${out.slice(0, l.start)}\0${out.slice(l.end)}`
    return out
  }
  if (Array.isArray(value)) return value.map(withoutLinks)
  if (value !== null && typeof value === 'object')
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutLinks(v)]))
  return value
}

/** Rewrite each bare-name wikilink that names one file as a relative Markdown link. */
function fixWikilinks(c: Corpus): Sink & { fixed: string[] } {
  const fixed: string[] = []
  const problems: Sink = { errors: [], warnings: [] }
  for (const [file, { text, data }] of c.checked) {
    if (data === undefined) continue
    const ext = extname(file)
    // Each region's offset in the file, and its links.
    const regions: [number, Link[]][] = []
    let bodyAt = -1
    if (ext === '.md') {
      const { yaml, yamlRange, body, bodyStart } = split(text)
      bodyAt = bodyStart
      if (yaml !== null) regions.push([yamlRange.start, extractLinks(yaml)])
      regions.push([bodyStart, extractLinks(body)])
    } else regions.push([0, extractLinks(text)])

    // A wikilink in a field that refers by id is the field's form, and one in a schema outside its
    // prose, such as a `default` or an `enum` value, is no link. Both stay.
    const isSchema = c.schemaFiles.has(file)
    const byId = idPlaces(c, file, data)
    const keepsValues = (start: number, end: number, replacement: string): boolean => {
      if (byId.length === 0 && !isSchema) return true
      try {
        const after = readData(`${text.slice(0, start)}${replacement}${text.slice(end)}`, ext)
        if (isSchema) return isDeepStrictEqual(withoutProse(after), withoutProse(data))
        return byId.every((at) => isDeepStrictEqual(valueAt(after, at), valueAt(data, at)))
      } catch {
        // The check on the whole file below reports it.
        return true
      }
    }
    // A quoted string writes `\` as `\\`, so a link the file's text shows may be escaped in the
    // data.
    const linksInData = (start: number, end: number, replacement: string): boolean => {
      try {
        const after = readData(`${text.slice(0, start)}${replacement}${text.slice(end)}`, ext)
        return isDeepStrictEqual(withoutLinks(after), withoutLinks(data))
      } catch {
        return false
      }
    }
    const edits: { start: number; end: number; with: string }[] = []
    for (const [offset, links] of regions)
      for (const link of links) {
        if (link.kind !== 'wiki') continue
        const r = resolve(c, file, link)
        // A wikilink that holds a path conforms, so it stays.
        if (r === undefined || !('bare' in r)) continue
        const path =
          r.owner !== undefined && r.at !== undefined && !r.file.startsWith(`${REFERENCES}/`)
            ? relative(join(c.real, posix.dirname(file)), join(r.owner.real, r.at))
                .split(sep)
                .join('/')
            : posix.relative(posix.dirname(file), r.file)
        const label = link.text === '' ? stem(r.file) : link.text
        const replacement = markdownLink(label, path, link.fragment, link.embed)
        const [start, end] = [offset + link.start, offset + link.end]
        if (offset !== bodyAt && text[start - 1] === '\\' && !linksInData(start, end, replacement))
          continue
        if (keepsValues(start, end, replacement)) edits.push({ start, end, with: replacement })
      }
    if (edits.length === 0) continue
    let out = text
    for (const e of edits.sort((a, b) => b.start - a.start))
      out = `${out.slice(0, e.start)}${e.with}${out.slice(e.end)}`

    // A wikilink in data must stay a string: `successor: [[X]]` is a YAML list, not a link.
    let same = false
    try {
      same = isDeepStrictEqual(withoutLinks(readData(out, ext)), withoutLinks(data))
    } catch {
      same = false
    }
    if (!same) {
      warn(
        problems,
        'fix_skipped',
        file,
        '(data)',
        'wikilinks not rewritten; write each one in data as a quoted string',
      )
      continue
    }
    try {
      writeFileSync(join(c.root, file), out)
      fixed.push(file)
    } catch (e) {
      fail(problems, 'unwritable', file, '(file)', `cannot write (${whyFailed(e)})`)
    }
  }
  // Some of the strings looked up above are no links, so `check` collects the copies needed.
  c.linked.clear()
  return { fixed, ...problems }
}

/**
 * Validate the corpus at `root` against the corpus-schema spec, version 0. Every problem is a line
 * in the report, including a file or folder that cannot be read or, with `fix`, written. Nothing
 * is thrown for them.
 *
 * With `fix`, first rewrite each bare-name wikilink that names one file as a relative Markdown
 * link, in place, in the root file, schema files and records. In a schema only its prose holds
 * links, so a `default` or an `enum` value stays. A file whose data would change is left as it is,
 * with a warning. The report then describes the corpus after the rewrite.
 */
export function validateCorpus(root: string, { fix = false } = {}): CorpusReport {
  let c = load(root)
  const fixes = fix ? fixWikilinks(c) : { fixed: [], warnings: [], errors: [] }
  if (fixes.fixed.length > 0) c = load(root)
  check(c)
  const errors = [...fixes.errors, ...c.errors]
  const warnings = [...fixes.warnings, ...c.warnings]
  return {
    root,
    name: c.name,
    identity: c.identity,
    version: c.package?.version,
    id: c.id,
    level: c.level,
    records: new Map(
      [...c.types].map(([name, t]) => [
        name,
        new Map([...t.records].map(([id, r]) => [id, r.data])),
      ]),
    ),
    files: new Map(
      [...c.types].map(([name, t]) => [
        name,
        new Map([...t.records].map(([id, r]) => [id, r.file])),
      ]),
    ),
    errors: errors.map(problemLine),
    warnings: warnings.map(problemLine),
    problems: [...errors, ...warnings],
    fixed: fixes.fixed,
  }
}
