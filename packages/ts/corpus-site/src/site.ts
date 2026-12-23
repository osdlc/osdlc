/**
 * The site of a corpus: a loaded corpus and a config resolved into the types, fields, records
 * and addresses the pages and the data files are made from. Built once per build.
 */
import { readFileSync } from 'node:fs'
import { join, posix } from 'node:path'
import {
  loadCorpus,
  type CorpusField,
  type CorpusModel,
  type CorpusRecord,
  type CorpusType,
  type FieldRef,
  type LoadedCorpus,
  type RecordTarget,
} from '@osdlc/corpus-schema'
import { split } from '@osdlc/frontmatter-lossless'
import {
  fillTemplate,
  filterNames,
  validateConfig,
  type BadgeColor,
  type CorpusSiteConfig,
  type DerivedConfig,
  type FieldConfig,
  type KeysFrom,
  type MarkConfig,
  type MatrixViewConfig,
  type RelatedConfig,
  type SectionConfig,
  type TypeConfig,
  type WhereConfig,
} from './config.ts'
import type { DataField, DataOption } from './data-types.ts'
import { parseSort } from './url-state.ts'
import type { SortState } from './filter.ts'
import { defaultFormat, formatScalar } from './format.ts'
import {
  defaultColumns,
  defaultControl,
  fieldSchemaAt,
  fieldShape,
  humanize,
  type FieldShape,
} from './schema.ts'
import { slugify } from './slug.ts'
import { parseWholeLink } from './link.ts'
import { oneLine } from './value-text.ts'

/** What `Site` and `loadSite` need beside the corpus. */
export interface SiteOptions {
  /** The path the site is served under, such as `/` or `/docs/corpus/`. Default `/`. */
  base?: string
  /** The publisher's config. */
  config?: CorpusSiteConfig
  /** The root file's Markdown body, for the home page. `loadSite` reads it. */
  rootBody?: string | null
  /** Whether the site has a search page and index. Default true. */
  search?: boolean
}

/** A field of a type as the site shows it. */
export interface SiteField extends Omit<DataField, 'options'> {
  /** The values of an enum field. Their counts are filled per type by the data files. */
  options: Omit<DataOption, 'count'>[]
  /** The field's `x-ref`, or null. */
  ref: FieldRef | null
  required: boolean
  /** Whether the config hides the field. */
  hidden: boolean
  /** Whether the name is dotted: a field inside an object, shown with its parent on a record page. */
  nested: boolean
  order: number
  /** Where the labels of an object value's keys come from, or null. */
  keysFrom: KeysFrom | null
  /** How the site works the field out, or null for a field the records hold. */
  derived: DerivedConfig | null
  /** What to show of the records the field names, beside their links, or null. */
  show: string[] | string | null
  /** The text of a link to a record the field names, as a template, or null for its title. */
  linkText: string | null
  /** A badge after the value on some records, or null. */
  mark: MarkConfig | null
}

/** A view of a type with its address. */
export interface SiteView extends MatrixViewConfig {
  type: SiteType
  url: string
}

/** A type as the site shows it. */
export interface SiteType {
  /** The key of the type's corpus: `''` for the loaded one. */
  corpus: string
  name: string
  slug: string
  label: string
  singular: string
  icon: string | null
  blurb: string | null
  /** Markdown shown above the list. */
  intro: string | null
  description: string | null
  /** The index page, or null for a hidden type and for a type of another corpus. */
  url: string | null
  count: number
  /**
   * Every field: the schema's top-level fields in order, then the dotted, derived, and column,
   * filter or default sort paths the config adds.
   */
  fields: SiteField[]
  columns: string[]
  filters: string[]
  sort: SortState | null
  sections: SectionConfig[]
  titleTemplate: string | null
  summaryTemplate: string | null
  /** The filters a reader starts with, as the page's address writes them. */
  defaultFilters: Record<string, string[]>
  related: RelatedConfig[]
  views: SiteView[]
  searchWeight: number
  source: CorpusType
}

/** A record with what the site adds to it. */
export interface SiteRecord {
  corpus: string
  type: SiteType
  record: CorpusRecord
  slug: string
  /** The record's page, on this site or another, or null when it has none. */
  url: string | null
  /** Whether the page is one this site builds. */
  local: boolean
  title: string
  summary: string | null
  /** The record's key in a data file's `targets`. */
  key: string
}

export { parseWholeLink, slugify }

const isObject = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * The value at a dotted path in a record's data, or undefined. A path steps through a list to
 * its items, and then gives the list of what it finds in each.
 */
export function valueAt(data: unknown, path: string): unknown {
  let at = data
  const parts = path.split('.')
  for (const [i, part] of parts.entries()) {
    if (Array.isArray(at)) {
      const rest = parts.slice(i).join('.')
      const found = at.flatMap((item) => {
        const value = valueAt(item, rest)
        return value === undefined || value === null ? [] : Array.isArray(value) ? value : [value]
      })
      return found.length === 0 ? undefined : found
    }
    if (!isObject(at)) return undefined
    at = at[part]
  }
  return at
}

const firstSentence = (text: string): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  const end = flat.search(/[.!?](\s|$)/)
  return end === -1 ? flat : flat.slice(0, end + 1)
}

const withSlash = (path: string): string => {
  const p = `/${path}/`.replace(/\/+/g, '/')
  return p
}

/** The Markdown body of a corpus's root file, or null when it has none or it cannot be read. */
export function readRootBody(model: CorpusModel): string | null {
  if (model.rootFile === null) return null
  try {
    return split(readFileSync(join(model.root, model.rootFile), 'utf8')).body
  } catch {
    return null
  }
}

/** The text of the `# heading` a body starts with, and the body without it. */
function splitHeading(body: string): { heading: string | null; rest: string } {
  // A closing run of `#` has a space before it, so the one of `# C#` is text.
  const m = /^\s*#[ \t]+(\S.*?)(?:[ \t]+#+)?[ \t]*(?:\r?\n|$)/.exec(body)
  return m === null
    ? { heading: null, rest: body }
    : { heading: m[1] as string, rest: body.slice(m[0].length) }
}

/**
 * The site of a loaded corpus. The constructor resolves the config against the corpus and
 * throws a `CorpusSiteConfigError` when it names a type or a field the corpus lacks.
 */
export class Site {
  readonly model: LoadedCorpus
  readonly config: CorpusSiteConfig
  /** The path the site is served under, with a leading and a trailing `/`. */
  readonly base: string
  readonly title: string
  readonly description: string | null
  /** Markdown for the home page, or null. */
  readonly intro: string | null
  /** Whether `intro` is the config's, which the home page shows first, and not the root file's body. */
  readonly introFromConfig: boolean
  readonly pageSize: number
  readonly locale: string
  readonly searchEnabled: boolean
  /** The loaded corpus's types that have pages, in navigation order. */
  readonly types: SiteType[]

  readonly #types = new Map<string, SiteType>()
  readonly #records = new Map<string, SiteRecord>()
  readonly #byType = new Map<SiteType, SiteRecord[]>()
  readonly #titles = new Map<SiteRecord, string>()

  constructor(model: LoadedCorpus, options: SiteOptions = {}) {
    const config = options.config ?? {}
    validateConfig(config, model)
    this.model = model
    this.config = config
    this.base = withSlash(options.base ?? '/')
    this.pageSize = config.pageSize ?? 50
    this.locale = config.locale ?? 'en'
    this.searchEnabled = options.search ?? true

    const root = splitHeading(options.rootBody ?? '')
    this.title = config.title ?? root.heading ?? model.name
    this.intro = config.intro ?? (root.rest.trim() === '' ? null : root.rest)
    this.introFromConfig = config.intro !== undefined
    this.description = config.description ?? null

    for (const corpus of [model, ...Object.values(model.corpora)])
      for (const type of corpus.types) {
        const siteType = this.#buildType(corpus, type)
        this.#types.set(`${corpus.key}\0${type.name}`, siteType)
        this.#byType.set(siteType, [])
      }
    for (const corpus of [model, ...Object.values(model.corpora)]) this.#addRecords(corpus)

    const order = config.typeOrder ?? []
    const rank = (t: SiteType): number => {
      const at = order.indexOf(t.name)
      return at === -1 ? order.length : at
    }
    this.types = model.types
      .map((t) => this.#types.get(`\0${t.name}`) as SiteType)
      .filter((t) => t.url !== null)
      .sort((a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : 1))

    // Titles last: a title template may name a reference, whose title is another record's.
    for (const record of this.#records.values()) {
      record.title = this.#titleOf(record)
    }
    for (const record of this.#records.values()) {
      const template = record.type.summaryTemplate
      record.summary = template === null ? null : this.#fill(template, record) || null
    }
  }

  #buildType(corpus: CorpusModel, type: CorpusType): SiteType {
    const local = corpus.key === ''
    const config: TypeConfig = (local ? this.config.types?.[type.name] : undefined) ?? {}
    const hidden = config.hidden === true || !local
    const slug = config.slug ?? slugify(type.name)
    const label = config.label ?? humanize(type.name)

    const shapes = type.fields.map((field) => ({
      field,
      shape: fieldShape(type, field.name, this.model),
    }))
    const fields: SiteField[] = shapes.map(({ field, shape }, i) => {
      const schema = fieldSchemaAt(type, field.name, this.model)
      return siteField(field.name, shape, field, schema, config.fields, i)
    })
    for (const name of Object.keys(config.fields ?? {})) {
      if (!name.includes('.') || Object.hasOwn(config.derived ?? {}, name)) continue
      const schema = fieldSchemaAt(type, name, this.model)
      const shape = fieldShape(type, name, this.model)
      fields.push(siteField(name, shape, null, schema, config.fields, fields.length))
    }
    for (const [name, derived] of Object.entries(config.derived ?? {})) {
      const shape: FieldShape = { kind: 'number', list: false, options: [] }
      const field = siteField(name, shape, null, undefined, config.fields, fields.length)
      fields.push({
        ...field,
        label: config.fields?.[name]?.label ?? derived.label,
        help: config.fields?.[name]?.help ?? derived.help ?? null,
        nested: false,
        derived,
      })
    }
    const sort = parseSort(config.sort)
    // A column, filter or sort the config names and nothing else describes: a path into an
    // object or a list.
    const named = [...(config.columns ?? []), ...(config.filters ?? []), sort?.field ?? 'title']
    for (const name of named) {
      if (name === 'title' || fields.some((f) => f.name === name)) continue
      const schema = fieldSchemaAt(type, name, this.model)
      const shape = fieldShape(type, name, this.model)
      fields.push(siteField(name, shape, null, schema, config.fields, fields.length))
    }
    const visible = shapes.filter(({ field }) => config.fields?.[field.name]?.hidden !== true)
    const columns = (config.columns ?? defaultColumns(visible)).filter(
      (name) => name === 'title' || config.fields?.[name]?.hidden !== true,
    )
    const filters = filterNames(type, config, this.model)
    for (const field of fields) {
      field.column = columns.includes(field.name)
      field.filter = filters.includes(field.name)
    }
    const url = hidden ? null : `${this.base}${slug}/`
    const siteType = {} as SiteType

    return Object.assign(siteType, {
      corpus: corpus.key,
      name: type.name,
      slug,
      label,
      singular: config.singular ?? type.title ?? label,
      icon: config.icon ?? null,
      blurb: config.blurb ?? (type.description === null ? null : firstSentence(type.description)),
      intro: config.intro ?? type.description,
      description: type.description,
      url,
      count: 0,
      fields,
      columns,
      filters,
      sort,
      sections: config.sections ?? [],
      titleTemplate: config.title ?? null,
      summaryTemplate: config.summary ?? null,
      defaultFilters: Object.fromEntries(
        Object.entries(config.defaultFilters ?? {}).map(([name, value]) => [
          name,
          Array.isArray(value) ? value : [value],
        ]),
      ),
      related: config.related ?? [],
      views:
        url === null
          ? []
          : (config.views ?? []).map((view) => ({
              ...view,
              type: siteType,
              url: `${url}${view.slug}/`,
            })),
      searchWeight: config.searchWeight ?? 1,
      source: type,
    } satisfies SiteType)
  }

  #addRecords(corpus: CorpusModel): void {
    const local = corpus.key === ''
    const other = local ? undefined : this.config.corpora?.[corpus.key]
    const taken = new Map<SiteType, Set<string>>()
    for (const record of corpus.records) {
      const type = this.#types.get(`${corpus.key}\0${record.type}`)
      if (type === undefined) continue
      // A view's path is the type's too, so no record takes it.
      const slugs = taken.get(type) ?? new Set<string>(type.views.map((view) => view.slug))
      taken.set(type, slugs)
      const stem = slugify(record.id)
      let slug = stem
      for (let n = 2; slugs.has(slug); n++) slug = `${stem}-${n}`
      slugs.add(slug)

      let url: string | null
      let isLocal = false
      if (local) {
        url = type.url === null ? null : `${type.url}${slug}/`
        isLocal = url !== null
      } else if (other?.hidden === true) url = null
      else if (other?.href !== undefined)
        url = `${other.href.replace(/\/*$/, '/')}${type.slug}/${slug}/`
      else {
        url = `${this.base}ref/${corpus.key}/${type.slug}/${slug}/`
        isLocal = true
      }
      const siteRecord: SiteRecord = {
        corpus: corpus.key,
        type,
        record,
        slug,
        url,
        local: isLocal,
        title: record.title,
        summary: null,
        key: `${local ? '' : `${corpus.key}:`}${type.slug}/${slug}`,
      }
      this.#records.set(`${corpus.key}\0${record.path}`, siteRecord)
      ;(this.#byType.get(type) as SiteRecord[]).push(siteRecord)
      type.count++
    }
  }

  #titleOf(record: SiteRecord, seen = new Set<SiteRecord>()): string {
    const done = this.#titles.get(record)
    if (done !== undefined) return done
    const template = record.type.titleTemplate
    // A record in the middle of its own title, through a chain of references, keeps its plain one.
    if (template === null || seen.has(record)) return record.record.title
    seen.add(record)
    const title = this.#fill(template, record, seen).trim() || record.record.title
    this.#titles.set(record, title)
    return title
  }

  /** `template` with each `{field}` replaced by the record's value as text. */
  fill(template: string, record: SiteRecord): string {
    return this.#fill(template, record)
  }

  #fill(template: string, record: SiteRecord, seen?: Set<SiteRecord>): string {
    return fillTemplate(template, (name) => {
      if (name === 'id') return record.record.id
      if (name === 'name') return record.record.name
      if (name === 'title') return record.record.title
      return this.textOf(record, name, seen).join(', ')
    })
      .replace(/\s+/g, ' ')
      .trim()
  }

  /**
   * The values of a field of a record as a reader sees them: a reference's target title, an
   * enum's label, a date or a number in its format. Empty when the record lacks the field.
   */
  textOf(record: SiteRecord, fieldName: string, seen?: Set<SiteRecord>): string[] {
    const field = this.readAs(record.type, fieldName)
    if (field === undefined) {
      // A path the config does not describe: through a reference, or into an object or a list.
      const through = this.follow(record, fieldName)
      if (through.length > 0 && !(through.length === 1 && through[0]?.record === record))
        return through.flatMap((at) =>
          at.path === 'title' ? [at.record.title] : this.textOf(at.record, at.path, seen),
        )
      const raw = this.#visible(record.type, fieldName, valueAt(record.record.data, fieldName))
      const items = Array.isArray(raw) && raw.every((v) => !isObject(v)) ? raw : [raw]
      return items.map((v) => oneLine(v)).filter(Boolean)
    }
    if (field.derived !== null)
      return [formatScalar(this.derivedValue(record, field.name), field.format, this.locale)]
    if (field.kind === 'json') {
      const value = valueAt(record.record.data, fieldName)
      const text = oneLine(this.#visible(record.type, fieldName, value))
      return text === '' ? [] : [text]
    }
    if (field.kind === 'reference')
      return this.referencesOf(record, fieldName).map((r) =>
        r.target === null
          ? r.text
          : seen === undefined
            ? r.target.title
            : this.#titleOf(r.target, seen),
      )
    const value = valueAt(record.record.data, fieldName)
    const values = Array.isArray(value)
      ? value
      : value === undefined || value === null
        ? []
        : [value]
    return values
      .filter((v) => ['string', 'number', 'boolean'].includes(typeof v))
      .map((v) => {
        if (field.kind === 'enum')
          return field.options.find((o) => o.value === String(v))?.label ?? String(v)
        // Text that is one whole link reads as the link's text.
        const plain = typeof v === 'string' ? linkText(v) : (v as number | boolean)
        return formatScalar(plain, field.format, this.locale)
      })
  }

  /** The value at `path` without the keys of its objects that the config hides. */
  #visible(type: SiteType, path: string, value: unknown): unknown {
    if (Array.isArray(value)) return value.map((v) => this.#visible(type, path, v))
    if (!isObject(value)) return value
    return Object.fromEntries(
      Object.entries(value)
        .filter(([key]) => this.field(type, `${path}.${key}`)?.hidden !== true)
        .map(([key, v]) => [key, this.#visible(type, `${path}.${key}`, v)]),
    )
  }

  /**
   * The field `path` names in `type`. A place inside an object or a list that the config does not
   * name counts when its schema says how its values read: an enum's labels or a date.
   */
  readAs(type: SiteType, path: string): SiteField | undefined {
    const known = this.field(type, path)
    if (known !== undefined || !path.includes('.')) return known
    const schema = fieldSchemaAt(type.source, path, this.model)
    const shape = fieldShape(type.source, path, this.model)
    return ['enum', 'date', 'datetime'].includes(shape.kind)
      ? siteField(path, shape, null, schema, undefined, 0)
      : undefined
  }

  /**
   * The values of a reference field of a record, in order: the record each names, or null with
   * the value's own text when it names none.
   */
  referencesOf(
    record: SiteRecord,
    fieldName: string,
  ): { target: SiteRecord | null; text: string; unresolved: string | null }[] {
    return record.record.references
      .filter((r) => r.field === fieldName)
      .sort((a, b) => pointerIndex(a.pointer) - pointerIndex(b.pointer))
      .map((r) => ({
        target: r.target === null ? null : (this.record(r.target) ?? null),
        text: linkText(r.value),
        unresolved: r.unresolved,
      }))
  }

  /**
   * Where a field path of a record leads: the record itself when its type has the field, else,
   * when the path starts with a reference field, the records that field names with the rest of
   * the path. `subject.category` on a statement gives its subject and `category`.
   */
  follow(record: SiteRecord, path: string): { record: SiteRecord; path: string }[] {
    if (
      path === 'title' ||
      this.field(record.type, path) !== undefined ||
      fieldSchemaAt(record.type.source, path, this.model) !== undefined
    )
      return [{ record, path }]
    const parts = path.split('.')
    for (let i = 1; i < parts.length; i++) {
      const head = parts.slice(0, i).join('.')
      const reference = this.field(record.type, head)?.kind === 'reference'
      if (!reference && fieldSchemaAt(record.type.source, head, this.model) === undefined) continue
      const named = this.namedAt(record, head)
      if (!reference && named.length === 0) continue
      const rest = parts.slice(i).join('.')
      return named.flatMap((target) => this.follow(target, rest))
    }
    return []
  }

  /**
   * The records a field of a record names: a reference field's targets, or the records that the
   * Markdown links at a path inside an object or a list point at.
   */
  namedAt(record: SiteRecord, path: string): SiteRecord[] {
    if (this.field(record.type, path)?.kind === 'reference')
      return this.referencesOf(record, path).flatMap((r) => (r.target === null ? [] : [r.target]))
    const value = valueAt(record.record.data, path)
    return (Array.isArray(value) ? value : [value]).flatMap((v) => {
      const link = typeof v === 'string' ? parseWholeLink(v) : null
      const target = link === null ? undefined : this.linked(record, link.href)
      return target === undefined ? [] : [target]
    })
  }

  /** The record a relative link written in a record's file points at, or undefined. */
  linked(from: SiteRecord, href: string): SiteRecord | undefined {
    if (/^[a-z][a-z0-9+.-]*:/i.test(href)) return undefined
    const target = safeDecode(href.split('#')[0] ?? '')
    const known = this.#bodyLink(from, target)
    if (known !== undefined) return known
    const at = this.#place(from.corpus, from.record.path, target)
    return at === null ? undefined : this.#records.get(`${at.corpus}\0${at.path}`)
  }

  /** The record a link of a record's body points at. The loader has resolved those, wikilinks by id included. */
  #bodyLink(from: SiteRecord | undefined, target: string): SiteRecord | undefined {
    const known = from?.record.links.find((l) => l.href === target || safeDecode(l.href) === target)
    return known === undefined ? undefined : this.record(known.target)
  }

  /**
   * The corpus and the path in it that a relative path written in a file names. A path into
   * `_references/<prefix>/` is one of the corpus with that prefix. Null outside the corpus.
   */
  #place(
    corpus: string,
    fromPath: string,
    target: string,
  ): { corpus: string; path: string } | null {
    const path = posix.normalize(posix.join(posix.dirname(fromPath), target))
    const copy = /^_references\/([^/]+)\/(.+)$/.exec(path)
    const model = corpus === '' ? this.model : this.model.corpora[corpus]
    if (copy !== null && model !== undefined) {
      const named = model.references[copy[1] as string]
      return named === undefined ? null : { corpus: named, path: copy[2] as string }
    }
    return path.startsWith('../') ? null : { corpus, path }
  }

  /**
   * Whether a record holds the values `where` asks for. A reference field matches by the id or
   * the title of the record it names, and any other field by its value as the file holds it.
   */
  matches(record: SiteRecord, where: WhereConfig | undefined): boolean {
    for (const [path, wanted] of Object.entries(where ?? {})) {
      const want = (Array.isArray(wanted) ? wanted : [wanted]).map(String)
      const held = this.follow(record, path).flatMap((at) => {
        if (at.path === 'title') return [at.record.title]
        if (this.field(at.record.type, at.path)?.kind === 'reference')
          return this.referencesOf(at.record, at.path).flatMap((r) =>
            r.target === null ? [r.text] : [r.target.record.id, r.target.title],
          )
        const value = valueAt(at.record.record.data, at.path)
        return (Array.isArray(value) ? value : [value]).filter((v) => v !== undefined).map(String)
      })
      if (!held.some((v) => want.includes(v))) return false
    }
    return true
  }

  readonly #incoming = new Map<string, Map<SiteRecord, SiteRecord[]>>()

  /**
   * The records of the type `from` whose field `via` names `target`, that pass `where`, in id
   * order. `via` is a reference field, or a path to Markdown links.
   */
  incoming(target: SiteRecord, from: string, via: string, where?: WhereConfig): SiteRecord[] {
    const key = `${from}\0${via}`
    let index = this.#incoming.get(key)
    if (index === undefined) {
      index = new Map()
      const type = this.type(from)
      for (const record of type === undefined ? [] : this.recordsOf(type))
        for (const to of this.namedAt(record, via)) {
          const held = index.get(to) ?? []
          if (!held.includes(record)) held.push(record)
          index.set(to, held)
        }
      this.#incoming.set(key, index)
    }
    const found = index.get(target) ?? []
    return where === undefined ? found : found.filter((record) => this.matches(record, where))
  }

  /** The value of a derived field of a record. */
  derivedValue(record: SiteRecord, name: string): number {
    const count = this.field(record.type, name)?.derived?.count
    if (count === undefined) return 0
    const found = this.incoming(record, count.from, count.via, count.where)
    if (count.distinct === undefined) return found.length
    // Counted by what the records hold: two records may have one title, and two numbers one text.
    const { distinct } = count
    return new Set(found.flatMap((r) => this.#held(r, distinct))).size
  }

  /** A key for each value at `path` of a record: the record a reference or a link names, else the value. */
  #held(record: SiteRecord, path: string): string[] {
    return this.follow(record, path).flatMap((at) => {
      if (at.path === 'title') return [at.record.title]
      if (this.field(at.record.type, at.path)?.kind === 'reference')
        return this.referencesOf(at.record, at.path).map((r) => r.target?.key ?? `\0${r.text}`)
      const value = valueAt(at.record.record.data, at.path)
      return (Array.isArray(value) ? value : [value])
        .filter((v) => v !== undefined && v !== null && v !== '')
        .map((v) => {
          const link = typeof v === 'string' ? parseWholeLink(v) : null
          const target = link === null ? undefined : this.linked(at.record, link.href)
          return target?.key ?? JSON.stringify(v)
        })
    })
  }

  /** Every view of every type, in navigation order. */
  views(): SiteView[] {
    return this.types.flatMap((type) => type.views)
  }

  /** The type named `name` in the corpus with key `corpus`, by default the loaded one. */
  type(name: string, corpus = ''): SiteType | undefined {
    return this.#types.get(`${corpus}\0${name}`)
  }

  /** The field of `type` named `name`, dotted names included. */
  field(type: SiteType, name: string): SiteField | undefined {
    return type.fields.find((f) => f.name === name)
  }

  /** The site record a `RecordTarget` names, in any corpus of the graph. */
  record(target: Pick<RecordTarget, 'corpus' | 'path'>): SiteRecord | undefined {
    return this.#records.get(`${target.corpus}\0${target.path}`)
  }

  /** The records of a type, by id. */
  recordsOf(type: SiteType): SiteRecord[] {
    return this.#byType.get(type) ?? []
  }

  /** Every record that has a page on this site: the loaded corpus's, then the referenced ones'. */
  pages(): SiteRecord[] {
    return [...this.#records.values()].filter((r) => r.local)
  }

  /** Every record of every corpus. */
  records(): SiteRecord[] {
    return [...this.#records.values()]
  }

  get homeUrl(): string {
    return this.base
  }

  get searchUrl(): string {
    return `${this.base}search/`
  }

  /** The address of a data file, such as `corpus.json` or `types/tasks.json`. */
  dataUrl(file: string): string {
    return `${this.base}data/${file}`
  }

  /** The address the site serves a file of a record folder at. */
  fileUrl(corpus: string, path: string): string {
    const encoded = path.split('/').map(encodeURIComponent).join('/')
    return this.dataUrl(`files/${corpus === '' ? '' : `${corpus}/`}${encoded}`)
  }

  /**
   * What a link written in a file of a corpus points at on this site: a record's page, a
   * type's index for its schema file, or a file of a record folder. `target` is the path as
   * written, percent-decoded, without its fragment. Null when it names none of those.
   */
  resolveLink(
    corpus: string,
    fromPath: string,
    target: string,
  ): { url: string | null; title: string } | null {
    const to = this.#bodyLink(this.#records.get(`${corpus}\0${fromPath}`), target)
    if (to !== undefined) return { url: to.url, title: to.title }
    const at = this.#place(corpus, fromPath, target)
    if (at === null) return null
    const { corpus: key, path } = at
    const record = this.#records.get(`${key}\0${path}`)
    if (record !== undefined) return { url: record.url, title: record.title }
    const corpusModel = key === '' ? this.model : this.model.corpora[key]
    const type = corpusModel?.types.find((t) => t.schemaFile === path)
    if (type !== undefined) {
      const siteType = this.type(type.name, key) as SiteType
      return { url: siteType.url, title: siteType.label }
    }
    if (this.fileRecords().has(`${key}\0${path}`))
      return { url: this.fileUrl(key, path), title: posix.basename(path) }
    return null
  }

  #files: Map<string, SiteRecord> | undefined

  /** The files of record folders the site serves, as `<corpus key>\0<path>`, with their record. */
  fileRecords(): Map<string, SiteRecord> {
    if (this.#files === undefined) {
      this.#files = new Map()
      for (const record of this.#records.values())
        if (record.local)
          for (const file of record.record.files)
            this.#files.set(`${record.corpus}\0${file}`, record)
    }
    return this.#files
  }
}

const pointerIndex = (pointer: string): number => {
  const m = /\/(\d+)$/.exec(pointer)
  return m === null ? 0 : Number(m[1])
}

export const safeDecode = (text: string): string => {
  try {
    return decodeURIComponent(text)
  } catch {
    return text
  }
}

/** The text of a reference value: a link's text, or the value. */
function linkText(value: unknown): string {
  if (typeof value !== 'string') return String(value)
  return parseWholeLink(value)?.text || value
}

function siteField(
  name: string,
  shape: FieldShape,
  field: CorpusField | null,
  schema: Record<string, unknown> | undefined,
  configs: Record<string, FieldConfig> | undefined,
  index: number,
): SiteField {
  const config = configs?.[name] ?? {}
  const text = (keyword: string): string | null =>
    typeof schema?.[keyword] === 'string' ? (schema[keyword] as string) : null
  const format =
    config.format === undefined
      ? defaultFormat(shape.kind)
      : typeof config.format === 'string'
        ? { kind: config.format }
        : config.format
  const options = shape.options.map((o) => {
    const value = config.values?.[o.value]
    return {
      value: o.value,
      label: value?.label ?? o.label,
      description: value?.description ?? o.description,
      color: (value?.color ?? null) as BadgeColor | null,
    }
  })
  return {
    name,
    label: config.label ?? text('title') ?? humanize(name),
    kind: shape.kind,
    list: shape.list,
    control: config.hidden === true ? 'hidden' : (config.control ?? defaultControl(shape)),
    column: false,
    filter: false,
    help: config.help ?? text('description'),
    note: config.note ?? null,
    info: config.info ?? null,
    link: config.link ?? null,
    format,
    options,
    ref: field?.ref ?? null,
    required: field?.required ?? false,
    hidden: config.hidden === true,
    nested: name.includes('.'),
    order: config.order ?? index,
    keysFrom: config.keysFrom ?? null,
    derived: null,
    show: config.show ?? null,
    linkText: config.linkText ?? null,
    mark: config.mark ?? null,
  }
}

/**
 * Load the corpus at `root` and build its site: `loadCorpus`, the root file's body, then
 * `new Site`. Throws a `CorpusSiteConfigError` for a config that does not fit the corpus.
 */
export function loadSite(root: string, options: SiteOptions = {}): Site {
  const model = loadCorpus(root)
  return new Site(model, { rootBody: readRootBody(model), ...options })
}
