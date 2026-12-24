/**
 * Loading a pack: read `pack.yaml` and its includes (or a built `pack.json`), check the
 * format, load the packs it requires, and qualify every name it uses.
 */
import { globSync, readFileSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join, resolve } from 'node:path'
import { parse as parseYaml } from 'yaml'
import { z } from 'zod'
import { IncludeFile, normalize, PACK_ID, PackFile, UPPER_NAME } from './format.ts'
import { localName } from './ir.ts'
import {
  ANY_KIND,
  isBuiltin,
  originOf,
  ruleSpec,
  type Pack,
  type Prop,
  type RecordDecl,
  type SchemaError,
  type Spec,
  setOrigin,
} from './pack.ts'

/**
 * Finds a required pack: a pack directory or a `pack.json` path, or undefined.
 *
 * @experimental
 */
export type Resolver = (id: string, range: string, from: string) => string | undefined

/**
 * Options for `loadPack`: where to find required packs.
 *
 * @experimental
 */
export interface LoadOptions {
  /** Pack directories or `pack.json` files by id, tried before `resolve`. */
  paths?: Record<string, string>
  /** Finds a pack `paths` does not name. Default: Node resolution of `@osdlc/pack-<id>/pack.json`. */
  resolve?: Resolver
}

/**
 * What `loadPack` returns: the pack, the packs it needs in load order, and the errors.
 *
 * @experimental
 */
export interface LoadResult {
  /** The pack asked for, when it loaded. */
  pack: Pack | undefined
  /** It and every pack it requires, each after the packs it requires. */
  packs: Pack[]
  errors: SchemaError[]
}

/**
 * Node resolution of `@osdlc/pack-<id>/pack.json` from the requiring pack's directory.
 *
 * @experimental
 */
export const nodeResolver: Resolver = (id, _range, from) => {
  try {
    return createRequire(join(from, 'package.json')).resolve(`@osdlc/pack-${id}/pack.json`)
  } catch {
    return undefined
  }
}

/** A zod issue as a load error. A bad record key carries its reason one level down. */
const zodErrors = (file: string, issues: z.core.$ZodIssue[]): SchemaError[] =>
  issues.map((i) => ({
    file,
    path: i.path.join('.'),
    message: i.code === 'invalid_key' ? (i.issues[0]?.message ?? i.message) : i.message,
  }))

function readYaml(file: string, errors: SchemaError[]): unknown {
  try {
    return parseYaml(readFileSync(file, 'utf8'))
  } catch (e) {
    errors.push({ file, path: '', message: (e as Error).message.split('\n')[0]! })
    return undefined
  }
}

const CATEGORIES = ['records', 'aliases', 'enums', 'kinds', 'relations', 'augment'] as const

/** Record `file` as where `pack` and each of its declarations were read, for compile's errors. */
function setOrigins(pack: Pack, file: string): void {
  setOrigin(pack, file)
  for (const c of CATEGORIES) for (const decl of Object.values(pack[c])) setOrigin(decl, file)
}

/** Read one pack from its directory: `pack.yaml` merged with the files it includes. */
function readSource(dir: string, errors: SchemaError[]): Pack | undefined {
  const file = join(dir, 'pack.yaml')
  const raw = readYaml(file, errors)
  if (raw === undefined) return undefined
  const parsed = PackFile.safeParse(raw)
  if (!parsed.success) {
    errors.push(...zodErrors(file, parsed.error.issues))
    return undefined
  }
  const { pack: id, version, description, requires, include, ...decls } = parsed.data
  const pack: Pack = {
    pack: id,
    version,
    ...(description !== undefined && { description }),
    requires: requires ?? {},
    ...normalize(decls),
  }
  setOrigins(pack, file)
  const read = new Set<string>() // a file two globs match is read once
  for (const pattern of include ?? []) {
    const files = globSync(pattern, { cwd: dir }).sort()
    if (!files.length)
      errors.push({ file, path: 'include', message: `'${pattern}' matches no files` })
    for (const rel of files) {
      const inc = join(dir, rel)
      if (read.has(inc)) continue
      read.add(inc)
      const incRaw = readYaml(inc, errors)
      if (incRaw === undefined) continue
      const r = IncludeFile.safeParse(incRaw)
      if (!r.success) {
        errors.push(...zodErrors(inc, r.error.issues))
        continue
      }
      const more = normalize(r.data)
      for (const c of CATEGORIES)
        for (const [name, decl] of Object.entries(more[c])) {
          if (Object.hasOwn(pack[c], name)) {
            errors.push({
              file: inc,
              path: `${c}.${name}`,
              message: 'already declared in this pack',
            })
            continue
          }
          ;(pack[c] as Record<string, unknown>)[name] = decl
          setOrigin(decl, inc)
        }
    }
  }
  return pack
}

/** A built `pack.json`. Generated, so only its outline is checked; compile checks the rest. */
const BuiltPack = z.object({
  pack: z.string().regex(PACK_ID, 'not a valid pack name'),
  version: z.string(),
  requires: z.record(z.string(), z.string()),
  records: z.record(z.string(), z.object({ props: z.record(z.string(), z.object({})) })),
  aliases: z.record(z.string(), z.object({})),
  enums: z.record(z.string(), z.array(z.object({ value: z.string() }))),
  kinds: z.record(z.string(), z.object({ props: z.record(z.string(), z.object({})) })),
  relations: z.record(z.string(), z.object({ from: z.array(z.string()), to: z.array(z.string()) })),
  augment: z.record(z.string(), z.object({ props: z.record(z.string(), z.object({})) })),
})

/** Read a built `pack.json`, alone: the packs it requires are not looked for. */
export function readBuilt(file: string, errors: SchemaError[]): Pack | undefined {
  let raw: unknown
  try {
    raw = JSON.parse(readFileSync(file, 'utf8'))
  } catch (e) {
    errors.push({ file, path: '', message: (e as Error).message })
    return undefined
  }
  const r = BuiltPack.safeParse(raw)
  if (!r.success) {
    errors.push(...zodErrors(file, r.error.issues))
    return undefined
  }
  setOrigins(raw as Pack, file)
  return raw as Pack
}

const isFile = (p: string) => {
  try {
    return statSync(p).isFile()
  } catch {
    return false
  }
}

/**
 * Load the pack in `dir` and the packs it requires. Errors are returned, not thrown.
 *
 * @experimental
 */
export function loadPack(dir: string, options: LoadOptions = {}): LoadResult {
  const errors: SchemaError[] = []
  const loaded = new Map<string, Pack>()
  const order: Pack[] = []
  const resolver = options.resolve ?? nodeResolver
  const paths = Object.fromEntries(
    Object.entries(options.paths ?? {}).map(([id, p]) => [id, resolve(p)]),
  )

  function visit(path: string, stack: string[]): Pack | undefined {
    const built = isFile(path)
    const file = built ? path : join(path, 'pack.yaml')
    const pack = built ? readBuilt(path, errors) : readSource(path, errors)
    if (!pack) return undefined
    loaded.set(pack.pack, pack)
    const from = built ? dirname(path) : path
    const deps: Pack[] = []
    for (const [id, range] of Object.entries(pack.requires)) {
      const at = `requires.${id}`
      if (id === pack.pack || stack.includes(id)) {
        errors.push({
          file,
          path: at,
          message: `requires cycle: ${[...stack, pack.pack, id].join(' -> ')}`,
        })
        continue
      }
      let dep = loaded.get(id)
      if (!dep) {
        const found =
          (Object.hasOwn(paths, id) ? paths[id] : undefined) ?? resolver(id, range, from)
        if (!found) {
          errors.push({ file, path: at, message: `cannot find pack '${id}'` })
          continue
        }
        dep = visit(found, [...stack, pack.pack])
        if (!dep) continue
        if (dep.pack !== id) {
          errors.push({
            file,
            path: at,
            message: `found pack '${dep.pack}' at ${found}, where '${id}' is required`,
          })
          continue
        }
      }
      deps.push(dep)
    }
    if (!built) errors.push(...qualify(pack, deps, file))
    order.push(pack)
    return pack
  }

  const pack = visit(resolve(dir), [])
  return { pack, packs: order, errors }
}

/** What a name can refer to. `types` are records and aliases, which share one namespace. */
type Category = 'types' | 'enums' | 'kinds' | 'relations'

const declares = (p: Pack, category: Category, name: string): boolean =>
  category === 'types'
    ? Object.hasOwn(p.records, name) || Object.hasOwn(p.aliases, name)
    : Object.hasOwn(p[category], name)

/**
 * Rewrite every name `pack` uses as `<pack>.<Name>`. An unqualified name is looked up in
 * the pack, then in the packs it requires directly; found in two of those, it is ambiguous. An
 * error names the file its declaration was read from, or `packFile` when none is recorded.
 */
export function qualify(pack: Pack, deps: Pack[], packFile: string): SchemaError[] {
  const errors: SchemaError[] = []
  let file = packFile // of the declaration being read
  const enter = (decl: object) => void (file = originOf(decl, packFile))
  const known = [pack, ...deps]

  function name(category: Category, ref: string, path: string): string {
    const err = (message: string) => (errors.push({ file, path, message }), ref)
    const dot = ref.indexOf('.')
    if (dot > 0) {
      const owner = known.find((p) => p.pack === ref.slice(0, dot))
      if (!owner) return err(`'${ref.slice(0, dot)}' is not this pack or one it requires`)
      if (!declares(owner, category, ref.slice(dot + 1))) return err(`'${ref}' is not declared`)
      return ref
    }
    if (declares(pack, category, ref)) return `${pack.pack}.${ref}`
    const hits = deps.filter((d) => declares(d, category, ref)).map((d) => `${d.pack}.${ref}`)
    if (hits.length === 1) return hits[0]!
    const what = category.slice(0, -1)
    return err(
      hits.length ? `'${ref}' is ambiguous: ${hits.join(', ')}` : `unknown ${what} '${ref}'`,
    )
  }

  function spec(s: Spec, path: string): void {
    if (s.type !== undefined && !isBuiltin(s.type)) s.type = name('types', s.type, `${path}.type`)
    if (typeof s.enum === 'string') s.enum = name('enums', s.enum, `${path}.enum`)
    if (s.ref && s.ref[0] !== ANY_KIND)
      s.ref = s.ref.map((r, i) => name('kinds', r, `${path}.ref.${i}`))
    if (s.relation !== undefined) {
      const own = `${pack.pack}.`
      const bare = !s.relation.includes('.')
      // A bare name a required pack declares, and this pack does not, would start a second,
      // parallel relation: say which one was meant.
      const rel = s.relation
      const shadows =
        bare && !declares(pack, 'relations', rel)
          ? deps.filter((d) => declares(d, 'relations', rel))
          : []
      if (shadows.length)
        errors.push({
          file,
          path: `${path}.relation`,
          message: `'${rel}' is declared by ${shadows.map((d) => `${d.pack}.${rel}`).join(', ')}; qualify it, or name this pack's own relation otherwise`,
        })
      s.relation =
        bare || s.relation.startsWith(own)
          ? own + localName(s.relation)
          : name('relations', s.relation, `${path}.relation`)
    }
    if (s.list) spec(s.list, `${path}.list`)
    if (s.map) spec(s.map, `${path}.map`)
  }
  const props = (ps: Record<string, Prop> | undefined, path: string) => {
    for (const [k, p] of Object.entries(ps ?? {})) spec(p, `${path}.props.${k}`)
  }
  const record = (r: RecordDecl, path: string) => {
    if (r.extends) r.extends = r.extends.map((e, i) => name('types', e, `${path}.extends.${i}`))
    props(r.props, path)
    for (const [i, rule] of (r.rules ?? []).entries()) {
      const s = ruleSpec(rule)
      if (s) spec(s, `${path}.rules.${i}.matchesWhen.spec`)
    }
  }

  for (const [n, r] of Object.entries(pack.records)) {
    enter(r)
    record(r, `records.${n}`)
  }
  for (const [n, a] of Object.entries(pack.aliases)) {
    enter(a)
    spec(a, `aliases.${n}`)
  }
  for (const [n, k] of Object.entries(pack.kinds)) {
    enter(k)
    record(k, `kinds.${n}`)
  }
  for (const [n, r] of Object.entries(pack.relations)) {
    enter(r)
    for (const end of ['from', 'to'] as const)
      if (r[end][0] !== ANY_KIND)
        r[end] = r[end].map((k, i) => name('kinds', k, `relations.${n}.${end}.${i}`))
    props(r.props, `relations.${n}`)
  }
  // An augment's target is qualified like any name, and each prop it adds is keyed
  // `<pack>.<prop>`, so it never meets a prop the target declares.
  const augment: Pack['augment'] = {}
  for (const [target, e] of Object.entries(pack.augment)) {
    enter(e)
    const at = `augment.${target}`
    const local = localName(target)
    const q = name(UPPER_NAME.test(local) ? 'types' : 'kinds', target, at)
    props(e.props, at)
    e.props = Object.fromEntries(Object.entries(e.props).map(([k, p]) => [`${pack.pack}.${k}`, p]))
    if (Object.hasOwn(augment, q))
      errors.push({ file, path: at, message: `augments '${q}' a second time; give it one entry` })
    else augment[q] = e
  }
  pack.augment = augment
  return errors
}
