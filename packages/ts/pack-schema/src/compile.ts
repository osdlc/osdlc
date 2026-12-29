/**
 * Compiling packs into one {@link Ir}: flatten records and kinds, apply augments, derive the
 * relations refs imply, and check what a single file cannot: that names exist, constraints
 * fit their types, rules name real properties and defaults are valid.
 */
import semver from 'semver'
import type { AliasDef, EnumDef, Ir, KindDef, RecordDef, RelationDef } from './ir.ts'
import { fits, localName, refSpec, type Links } from './ir.ts'
import { isAlias, packOf, pascal } from './names.ts'
import {
  ANY_KIND,
  CONSTRAINT_BASE,
  isBuiltin,
  LINKS,
  originOf,
  ruleSpec,
  type Pack,
  type DocumentSpec,
  type Prop,
  type Rule,
  type KindDecl,
  type RecordDecl,
  type SchemaError,
  type Spec,
} from './pack.ts'
import { evaluateRule, ruleMessage, ruleOf } from './rules.ts'
import { checkValue, type Issue } from './validate.ts'
import { regex } from './values.ts'
import { idInner, idPattern } from './wikilink.ts'

/**
 * What `compile` returns: the model and the errors found while resolving.
 *
 * @experimental
 */
export interface CompileResult {
  ir: Ir
  errors: SchemaError[]
}

/**
 * Resolve `packs` into one IR. A pack listed twice at one version counts once; every pack a
 * pack requires must be in the list. Errors are returned, never thrown; each names the file
 * `loadPack` read the declaration from (see `originOf`).
 *
 * @experimental
 */
export function compile(packs: readonly Pack[]): CompileResult {
  const errors: SchemaError[] = []
  const byId = new Map<string, Pack>()
  for (const p of packs) {
    const seen = byId.get(p.pack)
    if (seen && seen !== p && JSON.stringify(seen) !== JSON.stringify(p))
      errors.push({
        file: `pack ${p.pack}`,
        path: 'version',
        message:
          seen.version === p.version
            ? `given twice at ${p.version} with different declarations; is a generated/ out of date?`
            : `given at both ${seen.version} and ${p.version}`,
      })
    if (!seen) byId.set(p.pack, p)
  }
  const ir: Ir = { packs: {}, types: {}, enums: {}, kinds: {}, relations: {} }
  // Records and kinds by qualified name, before flattening.
  const decls = new Map<string, Decl>()
  // Props packs add by `augment`, by the qualified name of the record or kind they augment.
  const extra = new Map<string, Extra[]>()

  for (const p of byId.values()) {
    ir.packs[p.pack] = {
      version: p.version,
      ...(p.description !== undefined && { description: p.description }),
      requires: p.requires,
    }
    for (const [id, range] of Object.entries(p.requires)) {
      const dep = byId.get(id)
      if (!dep) errors.push(at(p, p, `requires.${id}`, `requires '${id}', which is not loaded`))
      else if (!semver.satisfies(dep.version, range))
        errors.push(at(p, p, `requires.${id}`, `'${id}' is ${dep.version}, which is not ${range}`))
    }
    for (const [n, r] of Object.entries(p.records))
      decls.set(`${p.pack}.${n}`, { decl: r, pack: p, path: `records.${n}` })
    for (const [n, a] of Object.entries(p.aliases)) {
      const name = `${p.pack}.${n}`
      ir.types[name] = { name, pack: p.pack, ...desc(a.description), spec: a } satisfies AliasDef
    }
    for (const [n, values] of Object.entries(p.enums)) {
      const name = `${p.pack}.${n}`
      ir.enums[name] = { name, pack: p.pack, values } satisfies EnumDef
    }
    for (const [n, k] of Object.entries(p.kinds))
      decls.set(`${p.pack}.${n}`, { decl: k, kind: k, pack: p, path: `kinds.${n}` })
    for (const [n, r] of Object.entries(p.relations)) {
      const name = `${p.pack}.${n}`
      ir.relations[name] = {
        name,
        pack: p.pack,
        ...desc(r.description),
        from: r.from,
        to: r.to,
        ...(r.inverse !== undefined && { inverse: r.inverse }),
        props: r.props ?? {},
        meta: r.meta ?? {},
      } satisfies RelationDef
    }
    for (const [target, e] of Object.entries(p.augment)) {
      const list = extra.get(target) ?? []
      for (const [name, prop] of Object.entries(e.props))
        list.push({ name, prop, pack: p, decl: e, target })
      extra.set(target, list)
    }
  }

  // Flatten: a record's props are its bases' in order, then its own (a same-named prop
  // replaces the inherited one where it stands), then props other packs add by `augment`.
  // Rules and `strict` are inherited the same way: bases first, the record's own last. A rule
  // two bases inherit from one record counts once.
  const done = new Map<string, RecordDef>()
  function flatten(name: string, stack: string[]): RecordDef | undefined {
    const hit = done.get(name)
    if (hit) return hit
    const entry = decls.get(name)
    if (!entry) return undefined
    const { decl, pack, path } = entry
    if (stack.includes(name)) {
      errors.push(
        at(pack, decl, `${path}.extends`, `extends cycle: ${[...stack, name].join(' -> ')}`),
      )
      return undefined
    }
    const props: Record<string, Prop> = {}
    const rules: Rule[] = []
    let strict = false
    for (const [i, base] of (decl.extends ?? []).entries()) {
      // Loading resolves `extends` among records and aliases; a hand-built Pack may name a kind too.
      const b = decls.get(base)?.kind ? undefined : flatten(base, [...stack, name])
      if (!b) {
        if (!decls.has(base) || decls.get(base)!.kind)
          errors.push(at(pack, decl, `${path}.extends.${i}`, `'${base}' is not a record`))
        continue
      }
      Object.assign(props, b.props)
      rules.push(...b.rules.filter((r) => !rules.includes(r)))
      strict ||= b.strict
    }
    Object.assign(props, decl.props)
    rules.push(...(decl.rules ?? []))
    // An augmented prop is keyed `<pack>.<prop>`, which no declared prop can be, so it meets
    // only the same augment arriving twice: once on a base, once on the record.
    for (const x of extra.get(name) ?? []) {
      if (Object.hasOwn(props, x.name))
        errors.push(
          at(
            x.pack,
            x.decl,
            `augment.${x.target}.props.${localName(x.name)}`,
            `'${name}' already has '${x.name}' from a record it extends`,
          ),
        )
      else props[x.name] = x.prop
    }
    const def: RecordDef = {
      name,
      pack: pack.pack,
      ...desc(decl.description),
      strict: decl.strict ?? strict,
      props,
      rules,
    }
    done.set(name, def)
    return def
  }
  for (const [name, entry] of decls) {
    const def = flatten(name, [])
    if (!def) continue
    const k = entry.kind
    if (k) {
      ir.kinds[name] = {
        ...def,
        props: documentType(def, entry, errors),
        ...(k.version !== undefined && { version: k.version }),
        meta: k.meta ?? {},
        document: { ...k.document, links: k.document?.links ?? 'id' },
      } satisfies KindDef
    } else ir.types[name] = def
  }
  for (const [target, [x]] of extra)
    if (x && !decls.has(target))
      errors.push(at(x.pack, x.decl, `augment.${target}`, `'${target}' is not a kind or record`))
  errors.push(...implied(ir, decls, byId))

  errors.push(...check(ir, byId, decls))
  return { ir, errors }
}

/**
 * Compile, throwing when the packs have errors: for packs a build has already checked.
 *
 * @experimental
 */
export function mustCompile(packs: readonly Pack[]): Ir {
  const { ir, errors } = compile(packs)
  if (errors.length)
    throw new Error(
      `packs do not compile:\n${errors.map((e) => `${e.file}: ${e.path}: ${e.message}`).join('\n')}`,
    )
  return ir
}

interface Extra {
  /** `<pack>.<prop>`. */
  name: string
  prop: Prop
  pack: Pack
  /** The `augment` entry, for its file. */
  decl: object
  target: string
}

/**
 * A kind's props with `document.type` applied: a `type` prop, first, that is the const the
 * document type names. It keeps the description of a `type` the kind inherits; a kind that
 * declares its own `type` (to make it optional, say) must give it that const.
 */
function documentType(def: RecordDef, entry: Decl, errors: SchemaError[]): Record<string, Prop> {
  const t = entry.kind?.document?.type
  if (t === undefined) return def.props
  const { type: inherited, ...rest } = def.props
  const own = Object.hasOwn(entry.decl.props, 'type') ? entry.decl.props.type : undefined
  if (own && own.const !== t)
    errors.push(
      at(
        entry.pack,
        entry.decl,
        `${entry.path}.props.type`,
        `document.type is '${t}', so type must be { const: ${t} }`,
      ),
    )
  const type = own ?? { const: t, required: true, ...desc(inherited?.description) }
  return { type, ...rest }
}

/**
 * The relations kinds' ref props imply, added to `ir.relations`. Each is `<kind>.<prop>`, or
 * the ref's `relation` name, which every kind holding the prop shares. A `relation` the
 * `relations` block declares is stored by the ref instead, where the holder and targets fit
 * its ends; then each kind its `from` names must hold that ref.
 */
function implied(ir: Ir, decls: Map<string, Decl>, packs: Map<string, Pack>): SchemaError[] {
  const errors: SchemaError[] = []
  const declared = new Set(Object.keys(ir.relations))
  const holders = new Map<string, Set<string>>()
  for (const kind of Object.values(ir.kinds)) {
    const { decl, pack, path } = decls.get(kind.name)!
    for (const [p, prop] of Object.entries(kind.props)) {
      const ref = refSpec(ir, prop)
      if (!ref?.ref) continue
      const name = ref.relation ?? `${kind.name}.${p}`
      const have = ir.relations[name]
      const err = (message: string) => errors.push(at(pack, decl, `${path}.props.${p}`, message))
      if (!have)
        ir.relations[name] = {
          name,
          pack: packOf(name),
          from: [kind.name],
          to: [...ref.ref],
          ...(ref.inverse !== undefined && { inverse: ref.inverse }),
          via: p,
          props: {},
          meta: {},
        } satisfies RelationDef
      else if (declared.has(name)) {
        const why = storeDeclared(have, kind.name, p, ref.ref, ref.inverse)
        if (why) err(`relation '${name}' ${why}`)
        else {
          have.via = p
          holders.set(name, (holders.get(name) ?? new Set()).add(kind.name))
        }
      } else if (
        have.via !== p ||
        have.inverse !== ref.inverse ||
        JSON.stringify(have.to) !== JSON.stringify(ref.ref)
      )
        err(
          `relation '${name}' is stored by ${have.from[0]}.${have.via} with other targets or name`,
        )
      else have.from.push(kind.name)
    }
  }
  for (const [name, held] of holders) {
    const r = ir.relations[name]!
    if (r.from[0] === ANY_KIND) continue
    // Reported where the fix goes: drop the kind from `from`, or give it the ref.
    const pack = packs.get(r.pack)!
    const decl = pack.relations[localName(name)]!
    for (const [i, k] of r.from.entries())
      if (!held.has(k))
        errors.push(
          at(
            pack,
            decl,
            `relations.${localName(name)}.from.${i}`,
            `relation '${name}' runs from ${k}, which does not store it in '${r.via}'`,
          ),
        )
  }
  return errors
}

const fitsAll = (end: string[], kinds: string[]) => kinds.every((k) => fits(end, k))

/** Why `holder`'s ref in `prop` cannot store the declared relation `r`, if it cannot. */
function storeDeclared(
  r: RelationDef,
  holder: string,
  prop: string,
  targets: string[],
  inverse: string | undefined,
): string | undefined {
  if (inverse !== undefined) return 'declares its inverse; the ref may not'
  if (Object.keys(r.props).length) return 'has props, which a ref cannot store'
  if (r.via !== undefined && r.via !== prop) return `is stored by another prop, '${r.via}'`
  if (!fitsAll(r.from, [holder]) || !fitsAll(r.to, targets))
    return `does not run from ${holder} to ${targets.join(' or ')}`
  return undefined
}

interface Decl {
  decl: RecordDecl
  /** Set when the record is a kind. */
  kind?: KindDecl
  pack: Pack
  /** Where it is declared: `kinds.<name>` or `records.<Name>`. */
  path: string
}

const desc = (d: string | undefined) => (d === undefined ? {} : { description: d })

function at(pack: Pack, decl: object, path: string, message: string): SchemaError {
  return { file: originOf(decl, `pack ${pack.pack}`), path, message }
}

/** The shape of value a spec holds: a ref is stored as a string. */
function valueShape(ir: Ir, spec: Spec): string {
  const b = baseOf(ir, spec)
  return b === 'ref' ? 'string' : b
}

/** Why `rule` cannot constrain `prop`, the property it names. */
function misfits(ir: Ir, rule: Rule, prop: Prop): string[] {
  const [kind, body] = ruleOf(rule)
  const out: string[] = []
  // A rule about whether a prop is present cannot name one with a default: the
  // validator fills it in, so it is always present there, while JSON Schema sees it absent.
  if (kind !== 'requiredWhen' && kind !== 'contains' && prop.default !== undefined)
    out.push(`'${body.prop}' has a default, so it is always present; ${kind} cannot test it`)
  const s = ruleSpec(rule)
  if (s) {
    // The spec narrows the prop, so both must describe the same shape of value.
    const [want, have] = [valueShape(ir, s), valueShape(ir, prop)]
    if (want !== have)
      out.push(`its spec is a ${want}, but '${body.prop}' is a ${have}; it can never hold`)
  }
  if (kind === 'contains' && baseOf(ir, prop) !== 'list') out.push(`'${body.prop}' is not a list`)
  else if (kind === 'contains' && prop.default !== undefined) {
    // Every value that leaves the prop out would fail the rule.
    const why = containsIssue(rule, prop.default, body.prop)
    if (why) out.push(`the default of '${body.prop}' fails it: ${why}`)
  }
  return out
}

/** Why a `contains` rule fails `value`, if it does. An invalid pattern is reported on its own. */
function containsIssue(rule: Rule, value: unknown, prop: string): string | undefined {
  try {
    const failure = evaluateRule<Issue>(rule, { [prop]: value }, () => undefined)
    return failure && ruleMessage(failure)
  } catch {
    return undefined
  }
}

/** The base a spec's constraints apply to. */
function baseOf(ir: Ir, spec: Spec): string {
  if (spec.list) return 'list'
  if (spec.map) return 'map'
  if (spec.ref) return 'ref'
  if (spec.enum !== undefined) return 'string'
  if ('const' in spec) return typeof spec.const
  if (spec.type === 'integer') return 'number'
  const t = spec.type ? ir.types[spec.type] : undefined
  if (t) return isAlias(t) ? baseOf(ir, t.spec) : 'record'
  return spec.type ?? 'unknown'
}

/**
 * The issues of a value a pack writes, such as a default. A value that cannot be checked, because
 * a pattern it meets does not compile or its records' defaults never end, is one issue.
 */
function valueIssues(
  ir: Ir,
  spec: Spec,
  value: unknown,
  links: Links,
  crossProject?: boolean,
): Issue[] {
  try {
    return checkValue(ir, spec, value, links, crossProject)
  } catch (e) {
    return [{ path: '', message: `cannot be checked: ${(e as Error).message}`, rule: 'type' }]
  }
}

function check(ir: Ir, packs: Map<string, Pack>, decls: Map<string, Decl>): SchemaError[] {
  const errors: SchemaError[] = []

  // An alias chain that loops has no base; the checks below would not end.
  const cycled = new Set<string>()
  for (const t of Object.values(ir.types)) {
    if (cycled.has(t.name)) continue
    const chain = [t.name]
    for (let s = isAlias(t) ? t.spec : undefined; s?.type && ir.types[s.type];) {
      const next = ir.types[s.type]!
      if (!isAlias(next)) break
      if (chain.includes(next.name)) {
        errors.push(
          at(
            packs.get(t.pack)!,
            (t as AliasDef).spec,
            `aliases.${localName(t.name)}`,
            `alias cycle: ${[...chain, next.name].join(' -> ')}`,
          ),
        )
        for (const n of chain) cycled.add(n)
        break
      }
      chain.push(next.name)
      s = next.spec
    }
  }
  if (errors.length) return errors

  function spec(s: Spec, file: string, path: string): void {
    const err = (message: string) => errors.push({ file, path, message })
    if (s.type !== undefined && !isBuiltin(s.type) && !ir.types[s.type])
      err(`unknown type '${s.type}'`)
    if (typeof s.enum === 'string' && !ir.enums[s.enum]) err(`unknown enum '${s.enum}'`)
    for (const r of s.ref ?? []) {
      if (r === ANY_KIND) continue
      if (!ir.kinds[r]) err(`unknown kind '${r}'`)
      const id = idPattern(ir, ir.kinds[r])
      if (id !== undefined && idInner(id) === undefined)
        err(
          `a ref to '${r}' needs its id pattern to be ^…$ with no other top-level ^, $ or |; it is ${id}`,
        )
    }
    const base = baseOf(ir, s)
    for (const [k, want] of Object.entries(CONSTRAINT_BASE))
      if (s[k as keyof typeof CONSTRAINT_BASE] !== undefined && base !== want)
        err(`'${k}' applies to a ${want}, not a ${base}`)
    if (s.pattern !== undefined) checkPattern(s.pattern, err)
    if (s.list) spec(s.list, file, `${path}.list`)
    if (s.map) spec(s.map, file, `${path}.map`)
  }

  const props = (ps: Record<string, Prop>, file: string, path: string) => {
    for (const [k, p] of Object.entries(ps)) spec(p, file, `${path}.props.${k}`)
  }

  // A default is checked where it lands: in each kind that holds it, in that kind's ref
  // encoding; in a record, which has no encoding of its own, all but its refs. Each prop
  // once per encoding. The default of a prop a pack adds is reported at its `augment` entry.
  const checked = new Map<Prop, Set<string>>()
  const added = new Map<Prop, { file: string; path: string }>()
  for (const p of packs.values())
    for (const [target, e] of Object.entries(p.augment))
      for (const [k, prop] of Object.entries(e.props))
        added.set(prop, {
          file: originOf(e, `pack ${p.pack}`),
          path: `augment.${target}.props.${localName(k)}`,
        })
  function defaults(
    ps: Record<string, Prop>,
    file: string,
    path: string,
    links: Links | 'record',
    crossProject = false,
  ): void {
    const encoding = `${links}:${crossProject}`
    for (const [k, p] of Object.entries(ps)) {
      if (p.default === undefined) continue
      const seen = checked.get(p) ?? new Set()
      if (seen.has(encoding)) continue
      checked.set(p, seen.add(encoding))
      const issues = valueIssues(
        ir,
        p,
        p.default,
        links === 'record' ? 'id' : links,
        crossProject,
      ).filter((i) => links !== 'record' || i.rule !== 'ref')
      if (issues.length)
        errors.push({
          file: added.get(p)?.file ?? file,
          path: `${added.get(p)?.path ?? `${path}.props.${k}`}.default`,
          message: `invalid default: ${issues[0]!.message}`,
        })
    }
  }

  for (const p of packs.values())
    for (const [n, a] of Object.entries(p.aliases))
      spec(a, originOf(a, `pack ${p.pack}`), `aliases.${n}`)
  // Where each rule is declared, to name an inherited one: `rules.0 of base.Document`.
  const declared = new Map<Rule, string>()
  for (const [name, { decl }] of decls)
    for (const [i, rule] of (decl.rules ?? []).entries())
      if (!declared.has(rule)) declared.set(rule, `rules.${i} of ${name}`)
  for (const [name, { decl, kind: asKind, pack, path }] of decls) {
    const r = ir.kinds[name] ?? (ir.types[name] as RecordDef | undefined)
    if (!r) continue
    const file = originOf(decl, `pack ${pack.pack}`)
    // A record's flattened props were declared by several records; check only its own.
    props(decl.props, file, path)
    const document = ir.kinds[name]?.document
    defaults(r.props, file, path, document?.links ?? 'record', document?.crossProject)
    for (const [i, rule] of (decl.rules ?? []).entries()) {
      const [kind, body] = Object.entries(rule)[0] as [
        string,
        {
          prop: string
          where?: Record<string, unknown>
          pattern?: string
          min?: number
          max?: number
        },
      ]
      const rp = `${path}.rules.${i}.${kind}`
      const err = (message: string) => errors.push({ file, path: rp, message })
      if (!Object.hasOwn(r.props, body.prop)) err(`'${body.prop}' is not a property of ${r.name}`)
      for (const [w, want] of Object.entries(body.where ?? {})) {
        const p = Object.hasOwn(r.props, w) ? r.props[w] : undefined
        if (!p) {
          err(`'${w}' is not a property of ${r.name}`)
          continue
        }
        // A record has no ref encoding of its own, so a ref's value may be in any, with a project or
        // without. The plain id comes first, because the first form's issue is the one reported.
        const forms: Pick<DocumentSpec, 'links' | 'crossProject'>[] = document
          ? [document]
          : [false, true].flatMap((crossProject) => LINKS.map((links) => ({ links, crossProject })))
        for (const v of Array.isArray(want) ? want : [want]) {
          const found = forms.map((f) => valueIssues(ir, p, v, f.links ?? 'id', f.crossProject)[0])
          const issue = found.includes(undefined) ? undefined : found[0]
          if (issue)
            errors.push({
              file,
              path: `${rp}.where.${w}`,
              message: `${JSON.stringify(v)} ${issue.message}`,
            })
        }
      }
      const s = ruleSpec(rule)
      if (s) spec(s, file, `${path}.rules.${i}.matchesWhen.spec`)
      if (Object.hasOwn(r.props, body.prop)) misfits(ir, rule, r.props[body.prop]!).forEach(err)
      if (kind === 'contains') {
        checkPattern(body.pattern!, err)
        if (body.max !== undefined && (body.min ?? 1) > body.max)
          err(`min ${body.min ?? 1} is more than max ${body.max}; it can never hold`)
      }
    }
    // An inherited rule was checked where it was declared, against the prop as it is there. Check
    // it again where the prop is another: one this record declares, the `type` its document type
    // gives it, or one of another base.
    const bases = (decl.extends ?? []).flatMap((b) => {
      const t = ir.types[b]
      return t && !isAlias(t) ? [t] : []
    })
    for (const rule of r.rules) {
      if (decl.rules?.includes(rule)) continue
      const { prop } = ruleOf(rule)[1]
      const target = Object.hasOwn(r.props, prop) ? r.props[prop]! : undefined
      if (!target || bases.some((b) => b.rules.includes(rule) && b.props[prop] === target)) continue
      const where = Object.hasOwn(decl.props, prop)
        ? `props.${prop}`
        : prop === 'type' && asKind?.document?.type !== undefined
          ? 'document.type'
          : 'extends'
      for (const m of misfits(ir, rule, target))
        errors.push({ file, path: `${path}.${where}`, message: `${declared.get(rule)}: ${m}` })
    }
  }
  for (const p of packs.values())
    for (const [target, e] of Object.entries(p.augment))
      props(e.props, originOf(e, `pack ${p.pack}`), `augment.${target}`)
  for (const r of Object.values(ir.relations)) {
    // Implied by a ref, which `spec` has checked, or of a pack not given, which is reported above.
    const decl = packs.get(r.pack)?.relations[localName(r.name)]
    if (!decl) continue
    const file = originOf(decl, `pack ${r.pack}`)
    const path = `relations.${localName(r.name)}`
    for (const end of ['from', 'to'] as const)
      for (const [i, k] of r[end].entries())
        if (k !== ANY_KIND && !ir.kinds[k])
          errors.push({ file, path: `${path}.${end}.${i}`, message: `unknown kind '${k}'` })
    props(r.props, file, path)
    defaults(r.props, file, path, 'id')
  }
  // Each declaration of a pack has one name in its types.ts (and records, aliases and enums
  // share JSON Schema's $defs); two declarations must not meet on one.
  for (const p of packs.values()) {
    const names = new Map<string, string>(RESERVED.map((n) => [n, 'a name types.ts declares']))
    const claim = (ts: string, path: string, decl: object) => {
      const other = names.get(ts)
      if (other) errors.push(at(p, decl, path, `its TypeScript name '${ts}' is also ${other}`))
      else names.set(ts, path)
    }
    for (const [n, r] of Object.entries(p.records)) claim(n, `records.${n}`, r)
    for (const [n, a] of Object.entries(p.aliases)) claim(n, `aliases.${n}`, a)
    for (const [n, e] of Object.entries(p.enums)) claim(n, `enums.${n}`, e)
    for (const [n, k] of Object.entries(p.kinds)) claim(pascal(n), `kinds.${n}`, k)
    for (const [n, r] of Object.entries(p.relations))
      claim(`${pascal(n)}Props`, `relations.${n}`, r)
  }
  return errors
}

/** The names emitTypes declares in every types.ts. */
const RESERVED = ['Kind', 'Kinds', 'Relation', 'Relations']

function checkPattern(source: string, err: (m: string) => void): void {
  try {
    regex(source)
  } catch (e) {
    err(`invalid pattern: ${(e as Error).message}`)
  }
}
