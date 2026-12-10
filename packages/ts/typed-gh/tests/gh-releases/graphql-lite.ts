/**
 * Just enough GraphQL for the fake GitHub API: a parser for the documents gh
 * sends, and an executor that reads plain objects without a schema.
 *
 * gh's own queries change from one release to the next, and a schema would
 * have to name every field every release asks for. Here a field is read off
 * the object by name instead. A function is called with the field's
 * arguments, a missing field is `null` and is counted, so a test can see what
 * the fake lacks. Every object in the fake world carries its `__typename`,
 * which decides whether an inline fragment applies.
 */

// ── the document ───────────────────────────────────────────────────────────

export type Value =
  | { kind: 'variable'; name: string }
  | { kind: 'literal'; value: unknown }
  | { kind: 'list'; values: Value[] }
  | { kind: 'object'; fields: Record<string, Value> }

export interface Field {
  kind: 'field'
  alias: string | null
  name: string
  args: Record<string, Value>
  selections: Selection[] | null
}

export type Selection =
  | Field
  | { kind: 'spread'; name: string }
  | { kind: 'inline'; on: string | null; selections: Selection[] }

export interface Operation {
  type: 'query' | 'mutation' | 'subscription'
  name: string | null
  defaults: Record<string, Value>
  selections: Selection[]
}

export interface Document {
  operations: Operation[]
  fragments: Record<string, { on: string; selections: Selection[] }>
}

/** A request the fake refuses, as GitHub's `errors` entry. */
export class GraphqlError extends Error {
  readonly type: string | undefined
  constructor(message: string, type?: string) {
    super(message)
    this.type = type
  }
}

const PUNCTUATION = new Set(['!', '$', '(', ')', ':', '=', '@', '[', ']', '{', '}', '|', '&'])

type Token =
  | { t: 'punct'; v: string }
  | { t: 'name'; v: string }
  | { t: 'number'; v: number }
  | { t: 'string'; v: string }
  | { t: 'spread' }
  | { t: 'end' }

function tokenize(text: string): Token[] {
  const out: Token[] = []
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r' || c === ',' || c === '﻿') {
      i += 1
    } else if (c === '#') {
      while (i < text.length && text[i] !== '\n') i += 1
    } else if (text.startsWith('...', i)) {
      out.push({ t: 'spread' })
      i += 3
    } else if (PUNCTUATION.has(c)) {
      out.push({ t: 'punct', v: c })
      i += 1
    } else if (text.startsWith('"""', i)) {
      const end = text.indexOf('"""', i + 3)
      if (end < 0) throw new GraphqlError('unterminated block string')
      out.push({ t: 'string', v: text.slice(i + 3, end).trim() })
      i = end + 3
    } else if (c === '"') {
      let s = ''
      i += 1
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\') {
          const e = text[i + 1]
          if (e === 'u') {
            s += String.fromCharCode(Number.parseInt(text.slice(i + 2, i + 6), 16))
            i += 6
            continue
          }
          s += e === 'n' ? '\n' : e === 't' ? '\t' : e === 'r' ? '\r' : (e ?? '')
          i += 2
          continue
        }
        s += text[i]
        i += 1
      }
      out.push({ t: 'string', v: s })
      i += 1
    } else if (/[-0-9]/.test(c)) {
      const m = /^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i))
      if (m === null) throw new GraphqlError(`bad number at ${i}`)
      out.push({ t: 'number', v: Number(m[0]) })
      i += m[0].length
    } else if (/[_A-Za-z]/.test(c)) {
      const m = /^[_A-Za-z][_0-9A-Za-z]*/.exec(text.slice(i))!
      out.push({ t: 'name', v: m[0] })
      i += m[0].length
    } else {
      throw new GraphqlError(`unexpected character ${JSON.stringify(c)}`)
    }
  }
  out.push({ t: 'end' })
  return out
}

/** Parse a GraphQL document: its operations and fragments. Throws {@link GraphqlError}. */
export function parseDocument(text: string): Document {
  const tokens = tokenize(text)
  let at = 0
  const peek = (): Token => tokens[at]!
  const take = (): Token => tokens[at++]!
  const isPunct = (v: string): boolean => {
    const t = peek()
    return t.t === 'punct' && t.v === v
  }
  const expect = (v: string): void => {
    if (!isPunct(v)) throw new GraphqlError(`expected ${v}`)
    at += 1
  }
  const name = (): string => {
    const t = take()
    if (t.t !== 'name') throw new GraphqlError('expected a name')
    return t.v
  }

  const value = (): Value => {
    const t = take()
    if (t.t === 'punct' && t.v === '$') return { kind: 'variable', name: name() }
    if (t.t === 'number' || t.t === 'string') return { kind: 'literal', value: t.v }
    if (t.t === 'name') {
      if (t.v === 'true') return { kind: 'literal', value: true }
      if (t.v === 'false') return { kind: 'literal', value: false }
      if (t.v === 'null') return { kind: 'literal', value: null }
      return { kind: 'literal', value: t.v }
    }
    if (t.t === 'punct' && t.v === '[') {
      const values: Value[] = []
      while (!isPunct(']')) values.push(value())
      expect(']')
      return { kind: 'list', values }
    }
    if (t.t === 'punct' && t.v === '{') {
      const fields: Record<string, Value> = {}
      while (!isPunct('}')) {
        const key = name()
        expect(':')
        fields[key] = value()
      }
      expect('}')
      return { kind: 'object', fields }
    }
    throw new GraphqlError('expected a value')
  }

  const args = (): Record<string, Value> => {
    const out: Record<string, Value> = {}
    if (!isPunct('(')) return out
    expect('(')
    while (!isPunct(')')) {
      const key = name()
      expect(':')
      out[key] = value()
    }
    expect(')')
    return out
  }

  const directives = (): void => {
    while (isPunct('@')) {
      expect('@')
      name()
      args()
    }
  }

  const type = (): void => {
    if (isPunct('[')) {
      expect('[')
      type()
      expect(']')
    } else {
      name()
    }
    if (isPunct('!')) expect('!')
  }

  const selections = (): Selection[] => {
    expect('{')
    const out: Selection[] = []
    while (!isPunct('}')) {
      if (peek().t === 'spread') {
        take()
        const t = peek()
        if (t.t === 'name' && t.v === 'on') {
          take()
          const on = name()
          directives()
          out.push({ kind: 'inline', on, selections: selections() })
        } else if (t.t === 'name') {
          out.push({ kind: 'spread', name: name() })
          directives()
        } else {
          directives()
          out.push({ kind: 'inline', on: null, selections: selections() })
        }
        continue
      }
      let fieldName = name()
      let alias: string | null = null
      if (isPunct(':')) {
        expect(':')
        alias = fieldName
        fieldName = name()
      }
      const fieldArgs = args()
      directives()
      out.push({
        kind: 'field',
        alias,
        name: fieldName,
        args: fieldArgs,
        selections: isPunct('{') ? selections() : null,
      })
    }
    expect('}')
    return out
  }

  const doc: Document = { operations: [], fragments: {} }
  while (peek().t !== 'end') {
    if (isPunct('{')) {
      doc.operations.push({ type: 'query', name: null, defaults: {}, selections: selections() })
      continue
    }
    const keyword = name()
    if (keyword === 'fragment') {
      const fragmentName = name()
      if (name() !== 'on') throw new GraphqlError('expected on')
      const on = name()
      directives()
      doc.fragments[fragmentName] = { on, selections: selections() }
      continue
    }
    if (keyword !== 'query' && keyword !== 'mutation' && keyword !== 'subscription') {
      throw new GraphqlError(`unexpected ${keyword}`)
    }
    const opName = peek().t === 'name' ? name() : null
    const defaults: Record<string, Value> = {}
    if (isPunct('(')) {
      expect('(')
      while (!isPunct(')')) {
        expect('$')
        const variable = name()
        expect(':')
        type()
        if (isPunct('=')) {
          expect('=')
          defaults[variable] = value()
        }
        directives()
      }
      expect(')')
    }
    directives()
    doc.operations.push({ type: keyword, name: opName, defaults, selections: selections() })
  }
  return doc
}

// ── execution ──────────────────────────────────────────────────────────────

/**
 * A field the executor calls: its arguments, already read, and the request's
 * context. It returns the field's value.
 */
export type Resolver = (args: Record<string, unknown>, context: unknown) => unknown

/**
 * Types an object can be an instance of without carrying that name as its
 * `__typename`. An inline fragment on one of these always applies, and one on
 * a concrete type applies only to an object of that type.
 */
const ABSTRACT = new Set([
  'Actor',
  'Assignee',
  'Comment',
  'Closable',
  'IssueOrPullRequest',
  'IssueTimelineItems',
  'Labelable',
  'Node',
  'ProjectV2Owner',
  'PullRequestTimelineItems',
  'Reactable',
  'RepositoryInfo',
  'RepositoryNode',
  'RepositoryOwner',
  'RequestedReviewer',
  'SearchResultItem',
  'StatusCheckRollupContext',
  'UniformResourceLocatable',
  'Updatable',
  'UpdatableComment',
  'GitObject',
  'ProfileOwner',
])

/** Whether a fragment on `on` applies to `object`. */
function applies(on: string | null, object: Record<string, unknown>): boolean {
  if (on === null || ABSTRACT.has(on)) return true
  return object['__typename'] === on
}

export interface Execution {
  data: unknown
  errors: { message: string; type?: string; path: (string | number)[] }[]
  /** `Type.field` for each field the world had no value for. */
  missing: Set<string>
}

/**
 * Run `operationName` (or the only operation) of `doc` against `root`, the
 * query or the mutation root object. A resolver that throws a
 * {@link GraphqlError} makes its field `null` and adds an error with its path.
 */
export function execute(
  doc: Document,
  roots: { query: Record<string, unknown>; mutation: Record<string, unknown> },
  variables: Record<string, unknown>,
  operationName: string | null,
  context: unknown,
): Execution {
  const operation =
    operationName === null
      ? doc.operations.length === 1
        ? doc.operations[0]
        : undefined
      : doc.operations.find((o) => o.name === operationName)
  if (operation === undefined) throw new GraphqlError('no operation to run')
  const vars: Record<string, unknown> = {}
  for (const [key, def] of Object.entries(operation.defaults)) vars[key] = read(def, {})
  Object.assign(vars, variables)
  const result: Execution = { data: null, errors: [], missing: new Set() }

  const fieldsOf = (selections: Selection[], object: Record<string, unknown>): Field[] => {
    const out: Field[] = []
    for (const s of selections) {
      if (s.kind === 'field') out.push(s)
      else if (s.kind === 'inline') {
        if (applies(s.on, object)) out.push(...fieldsOf(s.selections, object))
      } else {
        const fragment = doc.fragments[s.name]
        if (fragment === undefined) throw new GraphqlError(`no fragment ${s.name}`)
        if (applies(fragment.on, object)) out.push(...fieldsOf(fragment.selections, object))
      }
    }
    return out
  }

  const complete = (
    value: unknown,
    selections: Selection[] | null,
    path: (string | number)[],
  ): unknown => {
    if (value === null || value === undefined) return null
    if (selections === null) return value
    if (Array.isArray(value)) return value.map((v, i) => complete(v, selections, [...path, i]))
    if (typeof value !== 'object') return value
    return resolveObject(value as Record<string, unknown>, selections, path)
  }

  const resolveObject = (
    object: Record<string, unknown>,
    selections: Selection[],
    path: (string | number)[],
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {}
    for (const field of fieldsOf(selections, object)) {
      const key = field.alias ?? field.name
      if (field.name === '__typename') {
        out[key] = object['__typename'] ?? null
        continue
      }
      const args: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(field.args)) args[k] = read(v, vars)
      let value: unknown = object[field.name]
      try {
        if (typeof value === 'function') value = (value as Resolver).call(object, args, context)
      } catch (error) {
        if (!(error instanceof GraphqlError)) throw error
        out[key] = null
        result.errors.push({
          message: error.message,
          ...(error.type === undefined ? {} : { type: error.type }),
          path: [...path, key],
        })
        continue
      }
      if (value === undefined) result.missing.add(`${String(object['__typename'])}.${field.name}`)
      const completed = complete(value, field.selections, [...path, key])
      // A field asked for twice, once per fragment, merges its selections.
      const before = out[key]
      out[key] =
        before !== null &&
        typeof before === 'object' &&
        !Array.isArray(before) &&
        completed !== null
          ? { ...(before as object), ...(completed as object) }
          : completed
    }
    return out
  }

  const root = operation.type === 'mutation' ? roots.mutation : roots.query
  result.data = resolveObject(root, operation.selections, [])
  return result
}

/** A value from the document, with variables filled in. */
function read(value: Value, vars: Record<string, unknown>): unknown {
  switch (value.kind) {
    case 'variable':
      return vars[value.name] ?? null
    case 'literal':
      return value.value
    case 'list':
      return value.values.map((v) => read(v, vars))
    case 'object': {
      const out: Record<string, unknown> = {}
      for (const [k, v] of Object.entries(value.fields)) out[k] = read(v, vars)
      return out
    }
  }
}
