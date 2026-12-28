/**
 * A pack as a corpus-schema profile: a corpus that holds types and no records (the spec is
 * `packages/conformance/corpus-schema/SPEC.md`). Each kind whose document binding gives a folder
 * or a type is one type, `_schema/<folder>/<folder>.schema.json`. Only what corpus-schema checks
 * is carried: the kind's JSON Schema without defaults or descriptions, `x-id-pattern` for ids,
 * `x-record-file` for record folders, and `x-ref` on each ref a prop or its items hold. Relations,
 * inverses, augments and defaults stay in the pack, and so do rules, except as the schema's
 * `if`/`then` and `contains` hold them. Body sections are not emitted.
 *
 * A profile holds no records, so each type says `x-abstract: true`: it has no type folder, and a
 * corpus that uses the profile holds the records.
 */
import { stringify } from 'yaml'
import { type Ir, type KindDef } from '../ir.ts'
import { GENERATED, isAlias } from '../names.ts'
import { ANY_KIND, type Links, type Spec } from '../pack.ts'
import { idPattern } from '../wikilink.ts'
import { emitJsonSchema, type JsonSchema } from './json-schema.ts'

/**
 * The corpus-schema version a profile's root file declares.
 *
 * @experimental
 */
export const CORPUS_SCHEMA_VERSION = 0

/** The keyword beside `x-ref` that says how a ref names its record: `id` or `wikilink`. */
export const REF_FORM = 'x-ref-form'

/** The folder of a corpus that holds its types, `_schema/<type>/<type>.schema.json`. */
const SCHEMA_DIR = '_schema'

/**
 * Options for `emitCorpusProfile`: inline the required packs, or name each one's profile package.
 *
 * @experimental
 */
export interface CorpusProfileOptions {
  /** Hold the types of every pack the pack requires, at any depth, in place of `extends`. */
  inline?: boolean
  /** How refs are written, in place of each kind's `document.links`. */
  links?: Links
  /** The package name of a required pack's profile. Default `@osdlc/corpus-profile-<id>`. */
  parent?: (pack: string) => string
}

/**
 * A profile's files, by path relative to its root.
 *
 * @experimental
 */
export type CorpusProfile = Record<string, string>

/**
 * A kind's type folder: `document.folder`, else `document.type`.
 *
 * @experimental
 */
export const folderOf = (k: KindDef): string | undefined => k.document.folder ?? k.document.type

/** A pack that no profile can hold, as `emitCorpusProfile` throws it. */
export class ProfileError extends Error {}

const GIVE_FOLDER = 'give the kind a document.folder that is one'

/**
 * What a corpus-schema type name may not hold: it follows the rules of an id. `document.type` may
 * be any string, so as a folder it could name a path out of the profile. `_schema`, `_references`
 * and `node_modules` are folders corpus-schema keeps for itself or does not read.
 */
const NOT_A_TYPE_NAME =
  /^(?:_schema|_references|node_modules)$|^[ .]|[ .]$|[/\\:*?"<>|[\]#^\p{Cc}]/u

/** A name as corpus-schema compares it: `Notes` and `notes`, or `ß` and `ss`, are one. */
const fold = (name: string): string =>
  name.normalize('NFC').toUpperCase().toLowerCase().normalize('NFC')

/** `folderOf`, refusing a name that cannot be a type folder. */
function typeFolder(k: KindDef): string | undefined {
  const f = folderOf(k)
  if (f !== undefined && NOT_A_TYPE_NAME.test(f))
    throw new ProfileError(`${k.name}: '${f}' is not a type folder name; ${GIVE_FOLDER}`)
  return f
}

/**
 * The profile of `pack`, which `ir` holds with the packs it requires. Throws when a kind's folder
 * cannot be a type folder, or two kinds keep their documents in one folder.
 *
 * @experimental
 */
export function emitCorpusProfile(
  ir: Ir,
  pack: string,
  options: CorpusProfileOptions = {},
): CorpusProfile {
  const meta = ir.packs[pack]
  if (!meta) throw new Error(`unknown pack '${pack}'`)
  const { inline = false, parent = (id: string) => `@osdlc/corpus-profile-${id}` } = options
  const own = inline ? closure(ir, pack) : [pack]
  const parents = inline ? [] : Object.keys(meta.requires)
  const kinds = Object.values(ir.kinds).filter(
    (k) => own.includes(k.pack) && folderOf(k) !== undefined,
  )
  const byFolder = new Map<string, KindDef>()
  for (const k of kinds) {
    const f = typeFolder(k)!
    const same = fold(f)
    const other = byFolder.get(same)
    if (other)
      throw new ProfileError(`${other.name} and ${k.name} both keep their documents in ${f}/`)
    byFolder.set(same, k)
  }

  /** The corpus-schema type a ref to `kind` names, or undefined when no type holds it. */
  const typeName = (kind: string): string | undefined => {
    const k = kind === ANY_KIND ? undefined : ir.kinds[kind]
    if (!k || ![...own, ...parents].includes(k.pack)) return undefined
    const f = typeFolder(k)
    return f === undefined || own.includes(k.pack) ? f : `${k.pack}/${f}`
  }

  const files: CorpusProfile = {}
  for (const k of kinds) {
    const f = folderOf(k)!
    const links = options.links ?? k.document.links
    const { $schema, title, ...rest } = emitJsonSchema(ir, k.name, {
      links,
      defaults: false,
      descriptions: false,
    })
    const ids = idPattern(ir, k)
    const recordFile = k.document.recordFile
    const schema: JsonSchema = {
      $schema,
      $comment: GENERATED,
      title,
      'x-abstract': true,
      ...(ids !== undefined && { 'x-id-pattern': ids }),
      ...(recordFile !== undefined && { 'x-record-file': recordFile }),
      ...rest,
    }
    const props = schema.properties as Record<string, JsonSchema>
    for (const [name, p] of Object.entries(k.props)) {
      const at = refAt(ir, p)
      const types = at?.targets.map(typeName)
      if (!at || !types || types.includes(undefined)) continue
      const ref = { 'x-ref': types.length === 1 ? types[0] : types, [REF_FORM]: links }
      const holder = props[name]!
      if (at.items) holder.items = { ...(holder.items as JsonSchema | undefined), ...ref }
      else Object.assign(holder, ref)
    }
    files[`${SCHEMA_DIR}/${f}/${f}.schema.json`] = `${JSON.stringify(schema, null, 2)}\n`
  }
  files[`${pack}.corpus-schema.md`] = rootFile(own, parents, parent)
  files['README.md'] = readme(ir, pack, { own, parents, links: options.links, parent }, kinds)
  return Object.fromEntries(Object.entries(files).sort(([a], [b]) => (a < b ? -1 : 1)))
}

/** `pack` and every pack it requires, at any depth, that `ir` holds. */
function closure(ir: Ir, pack: string): string[] {
  const out: string[] = []
  const visit = (p: string) => {
    if (out.includes(p) || !ir.packs[p]) return
    out.push(p)
    for (const r of Object.keys(ir.packs[p].requires)) visit(r)
  }
  visit(pack)
  return out
}

/**
 * The kinds a prop refers to, itself or as list items, through aliases; undefined for a prop
 * that holds no ref where corpus-schema can check one: a map value, or inside a record.
 */
function refAt(ir: Ir, p: Spec): { targets: string[]; items: boolean } | undefined {
  const top = deref(ir, p)
  if (top.ref) return { targets: top.ref, items: false }
  const item = top.list && deref(ir, top.list)
  return item?.ref ? { targets: item.ref, items: true } : undefined
}

/** A spec with each alias it names replaced by the alias's spec. */
function deref(ir: Ir, s: Spec): Spec {
  const seen = new Set<string>()
  let out = s
  while (out.type !== undefined && !seen.has(out.type)) {
    const t = ir.types[out.type]
    if (!t || !isAlias(t)) break
    seen.add(out.type)
    out = t.spec
  }
  return out
}

function rootFile(own: string[], parents: string[], parent: (id: string) => string): string {
  const data = {
    'corpus-schema': CORPUS_SCHEMA_VERSION,
    level: 2,
    ...(parents.length && { extends: Object.fromEntries(parents.map((p) => [p, parent(p)])) }),
  }
  return [
    '---',
    stringify(data).trimEnd(),
    '---',
    '',
    `The types of the ${and(own)} ${own.length > 1 ? 'packs' : 'pack'}, generated by \`pack-schema corpus\`. Do not edit.`,
    'See [the README](README.md).',
    '',
    GENERATED,
    '',
  ].join('\n')
}

/** `a`, `a and b`, `a, b and c`. */
const and = (xs: string[]): string =>
  xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`

function readme(
  ir: Ir,
  pack: string,
  o: {
    own: string[]
    parents: string[]
    links: Links | undefined
    parent: (id: string) => string
  },
  kinds: KindDef[],
): string {
  const cell = (s: string) => s.replaceAll('|', '\\|').replaceAll('\n', ' ')
  const recordFiles = kinds.some((k) => k.document.recordFile !== undefined)
  const rows = kinds.map((k) => {
    const f = folderOf(k)!
    const id = idPattern(ir, k)
    const file = k.document.recordFile
    const type = k.document.type === undefined ? '' : `\`${cell(k.document.type)}\``
    return `| \`${f}/\` | \`${k.name}\` | ${type} | ${id === undefined ? 'any' : `\`${cell(id)}\``} |${recordFiles ? ` ${file === undefined ? '' : `\`${file}\``} |` : ''} ${cell(k.description ?? '')} |`
  })
  const form = o.links ? `\`${o.links}\`` : "each kind's `document.links`"
  const idLine =
    "- `x-id-pattern`: the kind's `id` pattern. A record's id is the longest part of its file name that matches it, followed by `-` or the end of the name, so `<id>-<slug>.md` has the id `<id>`. A record's `id` field must equal it."
  const crossing = kinds.some((k) => k.document.crossProject)
    ? ' Some patterns admit a record of another project, as `<project>:<id>`. corpus-schema has no form for that, so it reports such a ref as naming nothing.'
    : ''
  const refLine = `A ref is \`x-ref\`, naming its target's type, beside its pattern. \`${REF_FORM}\` says how it names the record: ${form}. A ref to several kinds lists their types.${crossing}`
  const { own, parents } = o
  const from = and(own.map((p) => `the ${p} pack ${ir.packs[p]!.version}`))
  const example = kinds[0] ? folderOf(kinds[0])! : '<folder>'
  // A strict kind's schema is closed, so corpus-schema lets no type add a field to it.
  const open = kinds.find((k) => !k.strict)
  const grow = open && folderOf(open)!
  const extend =
    (grow === undefined
      ? ''
      : ` To add fields to a type, list the other types in \`uses\` in place of \`${pack}/*\`, and write a type that builds on it: \`_schema/${grow}/${grow}.schema.yaml\` holding \`x-extends: ${pack}/${grow}\`.`) +
    (kinds.some((k) => k.strict)
      ? ' A type whose schema says `additionalProperties: false` takes no more fields.'
      : '')
  return [
    `# The ${pack} profile`,
    '',
    `A corpus-schema profile: a corpus with types and no records. It is generated from ${from} by \`pack-schema corpus\`. Do not edit it; change the pack and build again.`,
    '',
    GENERATED,
    '',
    parents.length
      ? `The root file extends the profile of each pack this one requires, under the pack's id as its prefix. A ref to a kind of one names the type \`<prefix>/<folder>\`.`
      : own.length > 1
        ? `It holds the types of the ${and(own)} packs, and extends nothing.`
        : 'It extends nothing.',
    '',
    `| Folder | Kind | \`type:\` | Id (\`x-id-pattern\`) |${recordFiles ? ' Record file (`x-record-file`) |' : ''} Holds |`,
    `| ------ | ---- | ------- | ---- |${recordFiles ? ' ---- |' : ''} ----- |`,
    ...rows,
    '',
    '## What a type checks',
    '',
    "Each `_schema/<folder>/<folder>.schema.json` is the kind's JSON Schema 2020-12, as the pack emits it, with:",
    '',
    idLine,
    ...(recordFiles
      ? [
          "- `x-record-file`, from the kind's `document.recordFile`: the file that holds a record kept in a folder of its own, such as `README.md` in `D-0001-a-slug/`.",
        ]
      : []),
    '- `x-abstract: true`: the profile holds no records of the type. A corpus that uses the type does.',
    `- ${refLine}`,
    '- `additionalProperties: false` when the kind is strict. A key of a pack the schema does not know, `<pack>.<prop>`, still passes, as in the pack.',
    "- the pack's rules, as far as JSON Schema holds them: `if`/`then`, and `contains`. Where a value leaves out a property that has a default in the pack, a rule reads the default.",
    '',
    'It leaves out what corpus-schema does not check: defaults, descriptions, relations and their inverses, augments, and body sections. The pack holds those.',
    '',
    '## Use it',
    '',
    `1. In your corpus's root file, set \`level: 2\`, extend this profile and use its types: \`extends: { ${pack}: '${o.parent(pack)}' }\` and \`uses: [${pack}/*]\`.`,
    `2. Keep each type's records in a folder named after it, such as \`${example}/\`.${extend}`,
    '3. Validate: `corpus-schema validate <corpus>`, with corpus-schema 0.9 or later.',
    '',
  ].join('\n')
}
