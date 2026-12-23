/**
 * The data files of a site: the JSON under `data/` that the pages fetch and that other code
 * may fetch too. See the README for the layout.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  DATA_VERSION,
  type CorpusData,
  type DataField,
  type DataRecord,
  type DataScalar,
  type DataTarget,
  type DataValue,
  type MatrixCell,
  type MatrixData,
  type MatrixItem,
  type RecordData,
  type RecordDataLink,
  type SearchData,
  type TableData,
  type TypeData,
} from './data-types.ts'
import { templateFields, type RelatedFieldConfig } from './config.ts'
import { displayPath, toTree } from './display.ts'
import { filterRecords } from './filter.ts'
import { plainText } from './markdown.ts'
import {
  parseWholeLink,
  slugify,
  valueAt,
  type Site,
  type SiteField,
  type SiteRecord,
  type SiteType,
  type SiteView,
} from './site.ts'
import { parseSort } from './url-state.ts'
import { isLinkable, keyLabel } from './value-text.ts'

/** The longest text value a type's data file keeps whole. Longer text is cut with `…`, but not a URL. */
export const MAX_TEXT = 160

/** How much of a record's body the search index keeps, in characters. */
export const SEARCH_BODY_CHARS = 4000

const isScalar = (v: unknown): v is DataScalar =>
  typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean'

const cut = (text: string): string =>
  text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1).trimEnd()}…` : text

/** Whether the table draws a value as a link, which it could not do with a part of the URL. */
const isUrl = (field: SiteField, value: string): boolean =>
  isLinkable(value) &&
  (field.kind === 'url' || field.format.kind === 'link' || /^https?:\/\/\S+$/.test(value))

/** A field's value in a type's data file. Adds the records its references name to `targets`. */
function dataValue(
  site: Site,
  record: SiteRecord,
  field: SiteField,
  targets: Record<string, DataTarget>,
): DataValue {
  let values: DataScalar[]
  if (field.kind === 'reference') {
    values = []
    for (const { target } of site.referencesOf(record, field.name)) {
      if (target === null) continue
      targets[target.key] = { title: target.title, url: target.url }
      values.push(target.key)
    }
  } else {
    const value = valueAt(record.record.data, field.name)
    values = (Array.isArray(value) ? value : [value])
      .filter(isScalar)
      .filter((v) => (field.kind === 'boolean' ? typeof v === 'boolean' : true))
      .filter((v) => (field.kind === 'number' ? typeof v === 'number' : true))
      .map((v) => (typeof v === 'string' && !isUrl(field, v) ? cut(v) : v))
      .filter((v) => v !== '')
  }
  if (values.length === 0) return null
  return field.list ? values : (values[0] as DataScalar)
}

const rank = (names: string[], name: string): number => {
  const at = names.indexOf(name)
  return at === -1 ? names.length : at
}

/** A field as a data file holds it. */
const dataField = (f: SiteField, tree: boolean): DataField => ({
  name: f.name,
  label: f.label,
  kind: f.kind,
  list: f.list,
  control: f.control,
  column: f.column,
  filter: f.filter,
  help: f.help,
  note: f.note,
  info: f.info,
  link: f.link,
  format: f.format,
  options: f.options.map((o) => ({ ...o, count: 0 })),
  ...(tree ? { tree } : {}),
})

/** Sets `count` of each option of each enum field to the records that hold the value. */
function countOptions(fields: DataField[], records: DataRecord[]): void {
  for (const field of fields) {
    if (field.options.length === 0 || field.tree === true) continue
    const counts = new Map<string, number>()
    for (const record of records) {
      const value = record.values[field.name]
      const held = Array.isArray(value)
        ? value
        : value === null || value === undefined
          ? []
          : [value]
      for (const v of new Set(held.map(String))) counts.set(v, (counts.get(v) ?? 0) + 1)
    }
    for (const option of field.options) option.count = counts.get(option.value) ?? 0
  }
}

/** A column of a table: the field, and how a record's value for it is made. */
interface Column {
  field: DataField
  value: (record: SiteRecord, targets: Record<string, DataTarget>) => DataValue
}

const holdsLink = (value: unknown): boolean =>
  (Array.isArray(value) ? value : [value]).some(
    (v) => typeof v === 'string' && parseWholeLink(v) !== null,
  )

/**
 * The column `path` names for records of `type`. A field of scalars keeps them, so it can be
 * filtered and sorted. An object, a list of objects, text that holds links and a path that
 * leads through a reference become trees.
 */
function columnOf(
  site: Site,
  type: SiteType,
  path: string,
  records: SiteRecord[],
  help: boolean,
  over: RelatedFieldConfig = {},
): Column {
  const known = site.field(type, path)
  const { label, ...shown } = over
  const tree = (record: SiteRecord): DataValue =>
    toTree(displayPath(site, record, path, shown), help)
  if (known === undefined) {
    // A path through a reference: the label is the last field's, in the type it leads to.
    const last = records.flatMap((r) => site.follow(r, path))[0]
    const end = last === undefined ? undefined : site.field(last.record.type, last.path)
    return {
      field: {
        name: path,
        label: label ?? end?.label ?? keyLabel(path.split('.').pop() as string),
        kind: 'json',
        list: false,
        control: 'hidden',
        column: true,
        filter: false,
        help: end?.help ?? null,
        note: null,
        info: null,
        link: null,
        format: { kind: 'text' },
        options: [],
        tree: true,
      },
      value: tree,
    }
  }
  if (known.derived !== null)
    return { field: dataField(known, false), value: (r) => site.derivedValue(r, known.name) }
  // A field that shows more than a scalar holds: fields of the records it names, or a mark. One
  // that is there only to sort by shows nothing.
  const shownAt = known.column || known.filter || help
  const more =
    (known.mark !== null && shownAt) ||
    ((known.show ?? shown.show ?? known.linkText ?? shown.linkText ?? null) !== null &&
      known.kind === 'reference')
  const asTree =
    more ||
    known.kind === 'json' ||
    ((known.kind === 'text' || known.kind === 'url') &&
      records.some((r) => holdsLink(valueAt(r.record.data, known.name))))
  const field = { ...dataField(known, asTree), ...(label === undefined ? {} : { label }) }
  return asTree
    ? { field, value: tree }
    : { field, value: (r, targets) => dataValue(site, r, known, targets) }
}

/** The rows of a table: one per record, with a value for each column. */
function tableRows(
  records: SiteRecord[],
  columns: Column[],
  targets: Record<string, DataTarget>,
  summary: boolean,
): DataRecord[] {
  return records.map((record) => {
    const values: Record<string, DataValue> = {}
    for (const column of columns) {
      const value = column.value(record, targets)
      if (value !== null) values[column.field.name] = value
    }
    return {
      id: record.record.id,
      url: record.url ?? '',
      title: record.title,
      summary: summary ? record.summary : null,
      values,
    }
  })
}

const CACHE = new WeakMap<Site, Map<SiteType, TypeData>>()

/** `data/types/<type>.json` for a type: what its records' columns, filters and default sort need, and no bodies. */
export function typeData(site: Site, type: SiteType): TypeData {
  const cache = CACHE.get(site) ?? new Map<SiteType, TypeData>()
  CACHE.set(site, cache)
  const done = cache.get(type)
  if (done !== undefined) return done
  const all = site.recordsOf(type)
  // The default sort needs its field here even when no column and no filter shows it.
  const sortedBy = type.sort?.field === 'title' ? undefined : type.sort?.field
  const columns = type.fields
    .filter((f) => f.column || f.filter || f.name === sortedBy)
    .sort((a, b) => rank(type.filters, a.name) - rank(type.filters, b.name) || a.order - b.order)
    .map((f) => columnOf(site, type, f.name, all, false))
  const targets: Record<string, DataTarget> = {}
  // A summary made only of the columns would say each row twice.
  const places = templateFields(type.summaryTemplate ?? '')
  const repeats = places.length > 0 && places.every((name) => type.columns.includes(name))
  const records = tableRows(all, columns, targets, !repeats)
  const fields = columns.map((c) => c.field)
  countOptions(fields, records)
  const data: TypeData = {
    version: DATA_VERSION,
    type: type.name,
    label: type.label,
    count: records.length,
    fields,
    columns: type.columns.filter((name) => name !== 'title'),
    ...(Object.keys(type.defaultFilters).length === 0 ? {} : { defaults: type.defaultFilters }),
    records,
    targets,
  }
  cache.set(type, data)
  return data
}

/** A table on a record's page: the records of another type that point at the record. */
export interface RelatedTable {
  label: string
  note: string | null
  /** The type of the listed records. */
  from: SiteType
  /** How many records the table lists. */
  total: number
  table: TableData
  /** The rows under each heading. One group with a null label when the table is not grouped. */
  groups: { label: string | null; rows: DataRecord[] }[]
  /** Whether the title is a column. Without it each row ends in a link to its record. */
  showTitle: boolean
}

/**
 * The related tables of a record's page, as its type's config asks for them. A table with no
 * rows is left out.
 */
export function relatedTables(site: Site, record: SiteRecord): RelatedTable[] {
  const out: RelatedTable[] = []
  for (const related of record.corpus === '' ? record.type.related : []) {
    const from = site.type(related.from)
    if (from === undefined) continue
    const found = site.incoming(record, related.from, related.via, related.where)
    if (found.length === 0) continue
    const columns = related.columns
      .filter((name) => name !== 'title')
      .map((name) => columnOf(site, from, name, found, true, related.fields?.[name]))
    const targets: Record<string, DataTarget> = {}
    const records = tableRows(found, columns, targets, false)
    // A column no row has a value for is left out.
    const held = columns.filter((c) => records.some((r) => r.values[c.field.name] !== undefined))
    const table: TableData = {
      fields: held.map((c) => ({ ...c.field, column: true })),
      columns: held.map((c) => c.field.name),
      records,
      targets,
    }
    const sorted = filterRecords(
      { version: DATA_VERSION, type: from.name, label: from.label, count: found.length, ...table },
      { query: '', filters: {}, sort: parseSort(related.sort ?? 'title'), page: 1 },
    )
    const groups = new Map<string, DataRecord[]>()
    const byRow = new Map(table.records.map((row, i) => [row, found[i] as SiteRecord]))
    for (const row of sorted) {
      const groupBy = related.groupBy
      const label =
        groupBy === undefined ? '' : site.textOf(byRow.get(row) as SiteRecord, groupBy).join(', ')
      groups.set(label, [...(groups.get(label) ?? []), row])
    }
    const byText = textOrder(site, found, related.groupBy ?? 'title')
    out.push({
      label: related.label,
      note: related.note ?? null,
      from,
      total: found.length,
      table,
      groups: [...groups.entries()]
        .sort(([a], [b]) => (a === '' ? 1 : b === '' ? -1 : byText(a, b)))
        .map(([label, rows]) => ({
          label: related.groupBy === undefined ? null : label || 'Other',
          rows,
        })),
      showTitle: related.columns.includes('title'),
    })
  }
  return out
}

/**
 * How the texts of the values at `path` of the records sort. A number or a date counts as what the
 * record holds, not as how it is written. When some record holds a number, a text that starts with
 * a number sorts by it, so `2-3` comes between 2 and 3. Other text sorts by the alphabet, with a
 * run of digits as a whole number: `Step 2` comes before `Step 10`. So does every text when one is
 * a version such as `1.10.0`, since YAML reads the version `1.9` beside it as a number.
 */
function textOrder(
  site: Site,
  records: SiteRecord[],
  path: string,
): (a: string, b: string) => number {
  const numbers = new Map<string, number>()
  const dates = new Map<string, string>()
  let versions = false
  for (const at of records.flatMap((r) => site.follow(r, path))) {
    const field = site.readAs(at.record.type, at.path)
    const isDate = [field?.kind, field?.format.kind].some((k) => k === 'date' || k === 'datetime')
    const value =
      field === undefined || field.derived === null
        ? valueAt(at.record.record.data, at.path)
        : site.derivedValue(at.record, at.path)
    const values = Array.isArray(value) ? value : [value]
    const texts = site.textOf(at.record, at.path)
    // Not a number a locale writes with dots, such as 1.200.000.
    versions ||= texts.some(
      (text, i) => typeof values[i] !== 'number' && /^\d+(?:\.\d+){2}/.test(text),
    )
    // A list that reads as one text, or that holds a value with no text, has no text per value.
    if (texts.length !== values.length) continue
    for (const [i, v] of values.entries()) {
      // A year alone sorts among the dates.
      if (isDate && isScalar(v)) dates.set(texts[i] as string, String(v))
      else if (typeof v === 'number' && !Number.isNaN(v)) numbers.set(texts[i] as string, v)
    }
  }
  const size = (text: string): number =>
    numbers.get(text) ?? Number(/^-?\d+(?:\.\d+)?/.exec(text)?.[0] ?? Infinity)
  return (a, b) => {
    const [x, y] = numbers.size > 0 && !versions ? [size(a), size(b)] : [0, 0]
    if (x !== y) return x < y ? -1 : 1
    return (dates.get(a) ?? a).localeCompare(dates.get(b) ?? b, undefined, { numeric: true })
  }
}

/** The values of one side of a matrix, and the keys of the ones a record holds. */
function matrixAxis(
  site: Site,
  type: SiteType,
  fieldName: string,
  records: SiteRecord[],
): {
  /** What the items are, in the plural: the label of the type a reference names, else the field's. */
  label: string
  items: (MatrixItem & { record: SiteRecord | null })[]
  keysOf: (r: SiteRecord) => string[]
} {
  const field = site.field(type, fieldName) as SiteField
  if (field.kind === 'reference') {
    const targets = (field.ref?.targets ?? [])
      .map((t) => site.type(t.type, t.corpus))
      .filter((t) => t !== undefined)
    const key = (r: SiteRecord): string => (targets.length > 1 ? r.key : r.slug)
    return {
      label: targets.length === 1 ? (targets[0] as SiteType).label : field.label,
      items: targets
        .flatMap((t) => site.recordsOf(t))
        .sort((a, b) => a.title.localeCompare(b.title))
        .map((r) => ({ key: key(r), title: r.title, url: r.url, record: r })),
      keysOf: (r) =>
        site
          .referencesOf(r, fieldName)
          .flatMap((ref) => (ref.target === null ? [] : [key(ref.target)])),
    }
  }
  const seen = new Set(records.flatMap((r) => site.textOf(r, fieldName)))
  const order = field.options.map((o) => o.label)
  const byText = textOrder(site, records, fieldName)
  const titles = [...seen].sort((a, b) => rank(order, a) - rank(order, b) || byText(a, b))
  const keys = keysFor(titles)
  return {
    label: field.label,
    items: titles.map((title) => ({
      key: keys.get(title) as string,
      title,
      url: null,
      record: null,
    })),
    keysOf: (r) => site.textOf(r, fieldName).map((title) => keys.get(title) ?? slugify(title)),
  }
}

/** A key for each title: its slug, with `-2`, `-3` after it when another title has the slug. */
function keysFor(titles: Iterable<string>): Map<string, string> {
  const keys = new Map<string, string>()
  const taken = new Set<string>()
  for (const title of titles) {
    if (keys.has(title)) continue
    const stem = slugify(title)
    let key = stem
    for (let n = 2; taken.has(key); n++) key = `${stem}-${n}`
    taken.add(key)
    keys.set(title, key)
  }
  return keys
}

const MATRICES = new WeakMap<SiteView, MatrixData>()

/**
 * A matrix view's table: a row per value of the `rows` field, a column per value of the
 * `columns` field that some record holds, and in each cell the records that hold both.
 */
export function matrixData(site: Site, view: SiteView): MatrixData {
  const done = MATRICES.get(view)
  if (done !== undefined) return done
  const { type } = view
  const records = site.recordsOf(type).filter((r) => site.matches(r, view.where))
  const rows = matrixAxis(site, type, view.rows, records)
  const columns = matrixAxis(site, type, view.columns, records)
  const cells = new Map<string, MatrixCell[]>()
  const usedColumns = new Set<string>()
  for (const record of records) {
    const value = view.cell.includes('{')
      ? site.fill(view.cell, record) || null
      : toTree(displayPath(site, record, view.cell), false)
    // A list may name one thing twice, and the record is still in the cell once.
    for (const row of new Set(rows.keysOf(record)))
      for (const column of new Set(columns.keysOf(record))) {
        usedColumns.add(column)
        const key = `${row}\0${column}`
        cells.set(key, [...(cells.get(key) ?? []), { url: record.url, title: record.title, value }])
      }
  }
  const shown = columns.items.filter((c) => usedColumns.has(c.key))
  const groupOf = (record: SiteRecord | null): string | null => {
    if (view.groupRowsBy === undefined || record === null) return null
    const by = view.groupRowsBy
    // A field of the type comes before the record's own id, name or title.
    if (site.field(record.type, by) === undefined) {
      if (by === 'title') return record.title
      if (by === 'id' || by === 'name') return record.record[by]
    }
    return site.textOf(record, by).join(', ') || null
  }
  const grouped = rows.items.flatMap(({ record }) => (record === null ? [] : [record]))
  const byText = textOrder(site, grouped, view.groupRowsBy ?? 'title')
  const withGroup = rows.items
    .map((item) => ({ item, group: groupOf(item.record) }))
    .sort((a, b) =>
      a.group === null || b.group === null
        ? Number(a.group === null) - Number(b.group === null)
        : byText(a.group, b.group),
    )
  const groupKeys = keysFor(withGroup.flatMap(({ group }) => (group === null ? [] : [group])))
  const groups = new Map<string, { key: string; label: string; count: number }>()
  for (const { group } of withGroup) {
    if (group === null) continue
    const held = groups.get(group) ?? {
      key: groupKeys.get(group) as string,
      label: group,
      count: 0,
    }
    held.count++
    groups.set(group, held)
  }
  const data: MatrixData = {
    version: DATA_VERSION,
    type: type.name,
    label: view.label,
    rowLabel: rows.label,
    columnLabel: columns.label,
    columns: shown.map(({ key, title, url }) => ({ key, title, url })),
    groups: [...groups.values()],
    rows: withGroup.map(({ item, group }) => ({
      key: item.key,
      title: item.title,
      url: item.url,
      summary:
        view.rowSummary === undefined || item.record === null
          ? null
          : site.fill(view.rowSummary, item.record) || null,
      group: group === null ? null : (groupKeys.get(group) as string),
      cells: shown.map((column) => cells.get(`${item.key}\0${column.key}`) ?? []),
    })),
  }
  MATRICES.set(view, data)
  return data
}

/** `data/corpus.json`: the corpus and the types that have pages. */
export function corpusData(site: Site): CorpusData {
  return {
    version: DATA_VERSION,
    name: site.model.name,
    title: site.title,
    description: site.description,
    identity: site.model.identity,
    corpusVersion: site.model.version,
    records: site.types.reduce((n, t) => n + t.count, 0),
    errors: site.model.errors.length,
    warnings: site.model.warnings.length,
    types: site.types.map((t) => ({
      name: t.name,
      label: t.label,
      singular: t.singular,
      description: t.description,
      count: t.count,
      url: t.url as string,
      data: site.dataUrl(`types/${t.slug}.json`),
    })),
    views: site.views().map((view) => ({
      type: view.type.name,
      label: view.label,
      url: view.url,
      data: site.dataUrl(viewDataFile(view)),
    })),
    search: site.searchEnabled ? site.dataUrl('search.json') : null,
  }
}

/** The data file of a view: `views/<type>/<view>.json`. */
export const viewDataFile = (view: SiteView): string => `views/${view.type.slug}/${view.slug}.json`

/** The data file of a record's page: `records/` and the page's path, as `.json`. */
export function recordDataFile(site: Site, record: SiteRecord): string {
  const page = (record.url as string).slice(site.base.length).replace(/\/$/, '')
  return `records/${page}.json`
}

/** A record page's data file (see `recordDataFile`): the record whole, with what it points at and what points at it. */
export function recordData(site: Site, record: SiteRecord): RecordData {
  const link = (
    field: string | null,
    to: SiteRecord | undefined,
    text: string,
  ): RecordDataLink => ({
    field,
    key: to?.key ?? null,
    title: to?.title ?? text,
    url: to?.url ?? null,
  })
  const pointerField = (pointer: string | null): string | null =>
    pointer === null ? null : (pointer.split('/')[1] ?? null)
  const r = record.record
  return {
    version: DATA_VERSION,
    id: r.id,
    type: r.type,
    path: r.path,
    identity: r.identity,
    url: record.url as string,
    title: record.title,
    summary: record.summary,
    valid: r.valid,
    data: r.data,
    body: r.body,
    references: [
      ...r.references.map((ref) =>
        link(
          ref.field,
          ref.target === null ? undefined : site.record(ref.target),
          String(ref.value),
        ),
      ),
      ...r.links.map((l) => link(null, site.record(l.target), l.text)),
    ],
    backlinks: r.incoming.map((b) => link(pointerField(b.pointer), site.record(b.from), b.from.id)),
    files: r.files.map((f) => site.fileUrl(record.corpus, f)),
  }
}

/** `data/search.json`: a row of text per record that has a page. */
export function searchData(site: Site, bodyChars = SEARCH_BODY_CHARS): SearchData {
  const types: string[] = []
  const weights: number[] = []
  const docs = site.pages().map((record): SearchData['docs'][number] => {
    let type = types.indexOf(record.type.singular)
    if (type === -1) {
      type = types.push(record.type.singular) - 1
      weights.push(record.type.searchWeight)
    }
    const fields = record.type.fields.filter((f) => (f.column || f.filter) && f.kind !== 'boolean')
    const text = [
      ...new Set([
        ...fields.flatMap((f) => site.textOf(record, f.name)),
        record.record.id === record.title ? '' : record.record.id,
      ]),
    ]
      .filter(Boolean)
      .join(' · ')
    const body = plainText(record.record.body ?? '').slice(0, bodyChars)
    return [record.url as string, record.title, type, text, body, record.summary ?? '']
  })
  const synonyms = (site.config.searchSynonyms ?? []).map((group) =>
    group.map((word) => word.toLowerCase()),
  )
  return {
    version: DATA_VERSION,
    types,
    weights,
    ...(synonyms.length === 0 ? {} : { synonyms }),
    docs,
  }
}

/** A data file: its path under `data/` and its content, made when asked for. */
export interface DataFile {
  path: string
  content: () => string | Uint8Array
}

/**
 * Every file under `data/`. The layout is in the README's table of data files.
 */
export function dataFiles(site: Site): DataFile[] {
  const json = (value: unknown): string => JSON.stringify(value)
  const files: DataFile[] = [{ path: 'corpus.json', content: () => json(corpusData(site)) }]
  if (site.searchEnabled) files.push({ path: 'search.json', content: () => json(searchData(site)) })
  for (const type of site.types)
    files.push({ path: `types/${type.slug}.json`, content: () => json(typeData(site, type)) })
  for (const view of site.views())
    files.push({ path: viewDataFile(view), content: () => json(matrixData(site, view)) })
  for (const record of site.pages())
    files.push({
      path: recordDataFile(site, record),
      content: () => json(recordData(site, record)),
    })
  for (const key of site.fileRecords().keys()) {
    const [corpus = '', path = ''] = key.split('\0')
    const root = corpus === '' ? site.model.root : (site.model.corpora[corpus]?.root ?? '')
    files.push({
      path: `files/${corpus === '' ? '' : `${corpus}/`}${path}`,
      content: () => readFileSync(join(root, path)),
    })
  }
  return files
}
